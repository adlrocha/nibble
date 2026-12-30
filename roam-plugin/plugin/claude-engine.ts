// Claude Code on a session's worker: what answers a request of the provider in `claude-contract.ts`.
//
// Pi asks its "model" for an answer, and Claude Code runs its whole loop in a native session of its own. This types what
// people write into that session and follows its transcript. Where Claude calls a tool the piece ends with a step
// (`claude-step.ts`), and Pi's next request goes on with the same turn. A turn typed in the terminal is followed the same
// way: the server puts its message into the chat (`claude-mirror.ts`), and it is found in the transcript already.
import { stat } from "node:fs/promises";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	contribute,
	type defineFacet,
	type FacetHost,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	type RegistryValue,
	reportError,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	CompactionTask,
	type ConversationId,
	chord,
	createProvider,
	defineDoc,
	defineExtension,
	GenerationTask,
	getCurrentTools,
	hook,
	type Message,
	ROOT_CONVERSATION_ID,
	type SimpleStreamOptions,
	type TranscriptContext,
	WorkerBusy,
	WorkerRuntime,
	withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { ClaudeAnswer, type ClaudeCall } from "./claude-answer.ts";
import { ARGUMENT_MAX, type ClaudeChoice, ClaudeCli } from "./claude-cli.ts";
import {
	type CarriedSettings,
	CLAUDE_API,
	CLAUDE_NAME,
	CLAUDE_TYPE,
	type ClaudeAsked,
	ClaudeLinks,
	ClaudeProvider,
	DEFAULT_MODEL,
	FIRST_SETTINGS,
	SETTINGS_ENV,
	STEP_TOOL,
} from "./claude-contract.ts";
import {
	FolderRefused,
	folderAsked,
	folderStep,
	foldersIn,
	fullPath,
	isFolder,
	shortPath,
	whyNot,
} from "./claude-folder.ts";
import { beforeIn, isSame, newsIn, toldOf, untypedIn, wordsIn } from "./claude-prompt.ts";
import { claudeStepTool } from "./claude-step.ts";
import { ClaudeTurn, sessionIdOf, sleep } from "./claude-turn.ts";
import { nibblePlugin } from "./plugin.ts";

const POLL_MS = 250;
/** Claude writes the calls it makes at once one by one. */
const TOGETHER_MS = 400;
/** How long a session that works no more may take to write its end. */
const QUIET_MS = 6_000;
/** How long a message may take to show up in the transcript. */
const TAKEN_MS = 45_000;
/** How long a Stop may take to be written. */
const STOPPED_MS = 5_000;
/** How long a chat's move to another folder may take to reach its worker. */
const MOVED_MS = 10_000;

/** A conversation's native session. `told`: the time of the newest message it was given; a fork starts with none. */
type Kept = {
	session: string;
	through: number;
	told: number;
	model: string;
	effort: string;
};
const NOTHING: Kept = { session: "", through: 0, told: 0, model: "", effort: "" };
const SessionDoc = defineDoc<Kept>({
	kind: nibblePlugin.id("claude-session"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ ...NOTHING }),
	checkpointWhen: () => true,
});

type Links = Reference<typeof ClaudeLinks>;
type Model = { readonly id: string; readonly api: string; readonly provider: string };

export function serveClaudeEngine(
	host: FacetHost<PiRoamPrincipal>,
	facet: Parameters<Parameters<typeof defineFacet>[0]>[1],
): void {
	thingHarness(facet, ClaudeProvider, () => ({}));
	contribute(host, nibblePlugin.id("claude-engine"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const busy = self.writable(0);
		self.contribute(WorkerBusy, busy);
		let steps = 0;
		// Pi closes the worker of a chat at rest, which a chat is from the moment of its Stop: Claude must have it first.
		const engine = new Engine(self.registry(SessionHarness), runtime, () => tellBusy());
		const tellBusy = () => {
			if (!engine.isEnding) busy.set(steps + engine.stopping);
		};
		self.open(
			async () => null,
			() => engine.end(),
		);
		self.contribute(ModelProviderCode, [{ kind: ClaudeProvider.name, load: async () => engine.provider() }]);
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: nibblePlugin.id("claude-engine"),
				tools: [
					claudeStepTool(
						runtime,
						(conversation) => engine.turnOf(conversation),
						(conversation) => engine.interrupt(conversation, true),
						(count) => {
							steps = count;
							tellBusy();
						},
						engine,
					),
				],
				hooks: [
					hook(GenerationTask, {
						// No other model is told of the step tool.
						beforeRequest: async ({ messages }, api, context) => {
							const ref = (await api.agent(context)).model;
							return ref !== undefined && api.models.getModel(ref.provider, ref.modelId)?.api === CLAUDE_API
								? undefined
								: { messages: messages.map(withoutStep) };
						},
						// The provider asks which conversation it answers.
						beforeProviderRequest: ({ model }, api) =>
							model.api === CLAUDE_API ? { payload: { conversation: api.conversationId } } : undefined,
						// A Stop between two pieces reaches Claude too.
						onRunEnd: (_end, api) => void engine.interrupt(api.conversationId),
					}),
					hook(CompactionTask, {
						// Claude makes room in its context itself: a summary would cost a turn and change nothing.
						beforeCompact: async (_compaction, api, context) => {
							const ref = (await api.agent(context)).model;
							return ref !== undefined && api.models.getModel(ref.provider, ref.modelId)?.api === CLAUDE_API
								? { kind: "decline" }
								: undefined;
						},
					}),
				],
			}),
		]);
	});
}

function withoutStep(message: Message): Message {
	if (message.role !== "system" || message.toolsAdded?.some(({ name }) => name === STEP_TOOL) !== true) return message;
	return { ...message, toolsAdded: message.toolsAdded.filter(({ name }) => name !== STEP_TOOL) };
}

function settingsIn(options: SimpleStreamOptions | undefined): CarriedSettings {
	const text = options?.env?.[SETTINGS_ENV];
	return text === undefined ? { ...FIRST_SETTINGS, device: "" } : (JSON.parse(text) as CarriedSettings);
}

/** The session's conversations with Claude. */
class Engine {
	readonly #harness: RegistryValue<OpenHarness | undefined>;
	readonly #runtime: RegistryValue<WorkerRuntime>;
	readonly #cli = new ClaudeCli();
	readonly #turns = new Map<ConversationId, ClaudeTurn>();
	/** Stops under way: the next message waits for them. */
	readonly #stops = new Map<ConversationId, Promise<void>>();
	/** Why the last answer about a conversation's folder was of no use. */
	readonly #useless = new Map<ConversationId, string>();
	/** This code goes (a reload, the worker's end) while Claude goes on. */
	#isEnding = false;

	readonly #onStops: () => void;

	constructor(
		harness: RegistryValue<OpenHarness | undefined>,
		runtime: RegistryValue<WorkerRuntime>,
		onStops: () => void,
	) {
		this.#harness = harness;
		this.#runtime = runtime;
		this.#onStops = onStops;
	}

	get isEnding(): boolean {
		return this.#isEnding;
	}

	/** How many Stops are on their way to Claude. */
	get stopping(): number {
		return this.#stops.size;
	}

	end(): void {
		this.#isEnding = true;
	}

	/** The conversation's session, also one from before a restart. */
	async turnOf(conversation: ConversationId): Promise<ClaudeTurn | undefined> {
		const known = this.#turns.get(conversation);
		if (known !== undefined) return known;
		const kept = await this.#kept(conversation);
		if (kept.session === "") return undefined;
		const turn = new ClaudeTurn(this.#cli, kept.session, kept.through);
		// Another caller may have been first.
		const first = this.#turns.get(conversation) ?? turn;
		this.#turns.set(conversation, first);
		return first;
	}

	/**
	 * Stops Claude where a turn of the conversation is under way. `isOfStep`: a step of it was, also one from before a
	 * restart, which this code hasn't followed yet.
	 */
	interrupt(conversation: ConversationId, isOfStep = false): Promise<void> {
		const before = this.#stops.get(conversation);
		if (before !== undefined) return before;
		const stop = this.#stop(conversation, isOfStep)
			.catch((error: unknown) => reportError("nibble: Claude Code could not be stopped", error, BACKGROUND_CONTEXT))
			.finally(() => {
				this.#stops.delete(conversation);
				this.#onStops();
			});
		this.#stops.set(conversation, stop);
		this.#onStops();
		return stop;
	}

	async #stop(conversation: ConversationId, isOfStep: boolean): Promise<void> {
		if (this.#isEnding) return;
		const known = this.#turns.get(conversation);
		const turn = known ?? (isOfStep ? await this.turnOf(conversation) : undefined);
		if (turn === undefined || (known !== undefined && !turn.isRunning)) return;
		const wasWorking = await turn.interrupt();
		// The chat ends here: what Claude still writes of this turn isn't news.
		const until = Date.now() + (wasWorking ? STOPPED_MS : 0);
		for (let isOver = false; !isOver; ) {
			await turn.pump();
			while (!isOver && turn.peek() !== undefined) isOver = turn.next()?.kind === "end";
			if (Date.now() >= until) break;
			if (!isOver) await sleep(POLL_MS);
		}
		await this.#keep(conversation, { through: turn.through });
	}

	provider() {
		const stream = (model: Model, context: TranscriptContext, options?: SimpleStreamOptions) => {
			const out = new ClaudeAnswer(model);
			this.#answer(model, context.messages, options, out).catch((error: unknown) => {
				// Worded so that Pi asks again: the code that takes over goes on with the turn.
				if (this.#isEnding)
					out.failed(false, "Connection closed: Claude Code is followed anew after a reload.", true);
				else out.failed(options?.signal?.aborted === true, error instanceof Error ? error.message : String(error));
			});
			return out.stream;
		};
		return createProvider({
			id: CLAUDE_TYPE,
			name: CLAUDE_NAME,
			baseUrl: "process://claude",
			// Claude Code signs in by itself: nothing secret passes through Pi.
			auth: { apiKey: { name: CLAUDE_NAME, resolve: async () => ({ auth: { apiKey: "external-process" } }) } },
			models: [],
			api: { stream, streamSimple: stream },
		});
	}

	async #answer(
		model: Model,
		messages: readonly Message[],
		options: SimpleStreamOptions | undefined,
		out: ClaudeAnswer,
	): Promise<void> {
		const signal = options?.signal;
		out.start();
		// Our hook says whose request it is; one beside a conversation (a summary, a name) has none.
		const asked = (await options?.onPayload?.({}, { id: model.id } as never)) as
			| { readonly conversation?: ConversationId }
			| undefined;
		const conversation = asked?.conversation;
		if (conversation === undefined)
			throw new Error("Claude Code works in a session of its own, not for a single answer beside one.");
		if (!getCurrentTools(messages).some(({ name }) => name === STEP_TOOL))
			throw new Error("Claude Code works with its own tools, so it can't be held to a list of Pi's.");
		const settings = settingsIn(options);
		const abort = () => void this.interrupt(conversation);
		signal?.addEventListener("abort", abort, { once: true });
		try {
			signal?.throwIfAborted();
			await this.#stops.get(conversation);
			const turn = await this.#open(conversation, model, messages, options?.reasoning, settings);
			if (signal?.aborted === true) {
				// Stopped while Claude was given the message: that Stop may have found nothing to stop yet.
				await this.#stops.get(conversation);
				turn.begin();
				await this.interrupt(conversation);
			}
			await this.#follow(conversation, turn, out, signal);
		} catch (error) {
			if (!(error instanceof FolderRefused) || signal?.aborted === true) throw error;
			out.steps([folderStep()]);
		} finally {
			signal?.removeEventListener("abort", abort);
		}
	}

	/** Gives Claude what is new, and answers with the turn to follow. */
	async #open(
		conversation: ConversationId,
		model: Model,
		messages: readonly Message[],
		reasoning: string | undefined,
		settings: CarriedSettings,
	): Promise<ClaudeTurn> {
		const kept = await this.#kept(conversation);
		const turn = await this.turnOf(conversation);
		// A chat made for a native session starts with what Claude knows already.
		const known =
			turn !== undefined && kept.told === 0 ? messages.findLast(({ role }) => role === "assistant")?.timestamp : 0;
		const news = newsIn(messages, Math.max(kept.told, known ?? 0));
		if (news.length === 0) {
			if (turn === undefined) throw new Error("There is nothing here for Claude Code to answer.");
			turn.begin();
			return turn;
		}
		const told = Math.max(...news.map(({ timestamp }) => timestamp));
		const picked = { model: model.id, effort: reasoning ?? "" };
		const choice: ClaudeChoice = {
			model: picked.model === DEFAULT_MODEL ? "" : picked.model,
			effort: picked.effort,
			permissions: settings.permissions === "own" ? "" : settings.permissions,
		};
		// Until Pi says that this chat works, the server must not take what is typed now for the terminal's.
		const { typed } = await this.#links((links, ctx) => links.hold({}, ctx));
		if (turn === undefined) {
			const last = messages.at(-1);
			if (last?.role === "toolResult" && last.toolName === STEP_TOOL && last.isError)
				throw new Error(
					"Claude Code needs a folder it may work in. Send again to choose one, or change this chat's folder.",
				);
			const cwd = await this.#folder(conversation, settings.device);
			const text = news.map(toldOf).join("\n\n");
			const prompt = `${beforeIn(messages, news, ARGUMENT_MAX - Buffer.byteLength(text))}${text}`;
			const session = await sessionIdOf(this.#cli, await this.#cli.start(cwd, prompt, choice));
			await this.#keep(conversation, { session, through: 0, told, ...picked });
			return this.#started(conversation, session, prompt);
		}
		turn.begin();
		await turn.pump();
		const unread = turn.unread();
		if (typed !== null && !unread.some((one) => isSame(one, typed))) unread.push(typed);
		const untyped = untypedIn(news, unread);
		turn.expect(...news.filter((one) => !untyped.includes(one)).map(wordsIn));
		if (untyped.length === 0) {
			await this.#keep(conversation, { told });
			return turn;
		}
		const text = untyped.map(toldOf).join("\n\n");
		// One Pi took over from a terminal keeps what it runs on until somebody picks something else.
		const isOther =
			kept.model === ""
				? picked.model !== DEFAULT_MODEL
				: kept.model !== picked.model || kept.effort !== picked.effort;
		const { session, isChoiceLeft } = await turn.send(text, choice, isOther, () =>
			this.#folder(conversation, settings.device),
		);
		await this.#keep(conversation, {
			told,
			// Kept as it was, the choice is taken at the next message Claude is idle for.
			...(isChoiceLeft ? {} : picked),
			...(session === turn.sessionId ? {} : { session, through: 0 }),
		});
		return session === turn.sessionId ? turn : this.#started(conversation, session, text);
	}

	/** A session Claude just started, from its first message here on. */
	async #started(conversation: ConversationId, session: string, text: string): Promise<ClaudeTurn> {
		const turn = new ClaudeTurn(this.#cli, session, 0);
		turn.begin();
		turn.expect(text);
		this.#turns.set(conversation, turn);
		for (const until = Date.now() + TAKEN_MS; Date.now() < until; await sleep(POLL_MS)) {
			await turn.pump();
			if (turn.skipTo(text)) return turn;
			if (!turn.isRunning) break;
		}
		return turn;
	}

	/** Streams what Claude does until it calls a tool or its turn ends. */
	async #follow(
		conversation: ConversationId,
		turn: ClaudeTurn,
		out: ClaudeAnswer,
		signal: AbortSignal | undefined,
	): Promise<void> {
		// Steps that ended early because they asked for something: they go on.
		const unfinished = turn.unfinished();
		if (unfinished.length > 0) return out.steps(unfinished);
		for (;;) {
			signal?.throwIfAborted();
			if (this.#isEnding) throw new Error("The session's worker ends.");
			await turn.pump();
			const event = turn.next();
			if (event === undefined) {
				await turn.flush();
				if (await this.#isOver(turn, out)) break;
				await sleep(POLL_MS);
				continue;
			}
			if (event.kind === "text" || event.kind === "thinking") out.said(event.kind, event.text);
			else if (event.kind === "usage") out.used(event.tokens);
			else if (event.kind === "prompt") {
				if (turn.heard(event.text)) continue;
				if (event.byPerson) out.said("text", event.text.replace(/^/gm, "> "));
				else out.said("thinking", event.text);
			} else if (event.kind === "tool") {
				const calls = await this.#together(turn, event);
				turn.took(calls);
				await this.#keep(conversation, { through: turn.through });
				return out.steps(calls);
			} else if (event.kind === "end" && turn.waiting === undefined) break;
		}
		turn.end();
		await this.#keep(conversation, { through: turn.through });
		out.done();
	}

	/** The calls Claude makes along with `first`. */
	async #together(turn: ClaudeTurn, first: ClaudeCall): Promise<ClaudeCall[]> {
		await sleep(TOGETHER_MS);
		await turn.pump();
		const calls = [first];
		for (let next = turn.peek(); next?.kind === "tool" || next?.kind === "usage"; next = turn.peek()) {
			turn.next();
			if (next.kind === "tool") calls.push(next);
		}
		return calls;
	}

	/** Whether a turn is over that didn't write its end: a command of Claude's own, or a session that ended. */
	async #isOver(turn: ClaudeTurn, out: ClaudeAnswer): Promise<boolean> {
		const quiet = Date.now() - turn.movedAt;
		if (!turn.isTyped || quiet < QUIET_MS) return false;
		const session = await turn.session();
		if (session?.isWorking === true) return false;
		const { waiting } = turn;
		if (waiting !== undefined && !waiting.startsWith("/")) {
			if (quiet < TAKEN_MS) return false;
			turn.forget();
			throw new Error(
				"Claude Code didn't take your message. Look at the session in its terminal, then send it again.",
			);
		}
		turn.forget();
		if (waiting !== undefined) out.said("text", `Claude Code ran ${waiting.split(/\s/, 1)[0]}.`);
		return true;
	}

	/** Where a new session works. */
	async #folder(conversation: ConversationId, device: string): Promise<string> {
		const location = await this.#location(conversation);
		if (device !== "" && location.machine !== device)
			throw new Error("Claude Code runs on the device Pi runs on. Choose a folder there, then send again.");
		const folder = await stat(location.folder).catch(() => undefined);
		if (folder?.isDirectory() !== true) throw new Error(`There is no folder ${location.folder}.`);
		return location.folder;
	}

	/** What a person is asked where Claude can't start in the chat's folder. */
	async ask(conversation: ConversationId): Promise<ClaudeAsked> {
		const { folder } = await this.#location(conversation);
		const why = this.#useless.get(conversation) ?? whyNot(folder);
		return folderAsked(why, await foldersIn(await this.#cli.list(), folder));
	}

	/** Moves the chat to the folder a person chose. One that is none leaves it, and the next question says so. */
	async move(conversation: ConversationId, written: string): Promise<string> {
		this.#useless.delete(conversation);
		const folder = fullPath(written);
		if (folder === undefined || !(await isFolder(folder))) {
			const why = folder === undefined ? "That isn't a full path." : `There is no folder ${shortPath(folder)}.`;
			this.#useless.set(conversation, why);
			return why;
		}
		const key = conversationKey(conversation);
		const { machine } = await this.#location(conversation);
		const { session, host } = this.#runtime.value;
		const placed = await chord(
			async (ctx) => {
				const workspace = session as string as WorkspaceId;
				const { list } = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
				const [row] = (await until(list, ({ rows }) => rows.length > 0, ctx)).rows;
				const thing = row === undefined ? undefined : idOf(AgentKind, row);
				if (thing === undefined) throw new Error("This chat has no agent.");
				const agent = withTicks(await ctx.get(AgentKind.contract, { workspace, thing }), "configure");
				if (agent === undefined) throw new Error("This chat's folder can't be changed.");
				return agent.moveLocation({ conversation: key, location: { machine, folder } }, ctx);
			},
			withChordHost(host, BACKGROUND_CONTEXT),
		);
		// The choice reaches the worker a moment later, and Claude must not be started where it was refused.
		for (const end = Date.now() + MOVED_MS; Date.now() < end; await sleep(POLL_MS))
			if ((await this.#location(conversation)).folder === placed?.folder)
				return `Claude Code works in ${shortPath(folder)}.`;
		throw new Error(`This chat could not be moved to ${shortPath(folder)}.`);
	}

	async #location(conversation: ConversationId) {
		const location = await this.#pi().location(conversationKey(conversation), BACKGROUND_CONTEXT);
		if (location === null || location === undefined)
			throw new Error("Claude Code needs a folder to work in. Choose one for this session, then send again.");
		return location;
	}

	#pi(): OpenHarness {
		const open = this.#harness.value;
		if (open === undefined) throw new Error("The session isn't open.");
		return open;
	}

	/** Asks the server about the chat's native sessions. */
	#links<T>(ask: (links: Links, ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
		const { host } = this.#runtime.value;
		return chord(async (ctx) => ask(await ctx.get(ClaudeLinks, {}), ctx), withChordHost(host, BACKGROUND_CONTEXT));
	}

	async #kept(conversation: ConversationId): Promise<Kept> {
		const { durable } = this.#pi();
		const kept = await durable.commit(
			async (tx) => ({ ...(await tx.doc(SessionDoc, conversation)) }),
			BACKGROUND_CONTEXT,
		);
		if (kept.session !== "" || conversation !== ROOT_CONVERSATION_ID) return kept;
		// A chat the server made for a native session.
		const link = await this.#links((links, ctx) => links.mine({}, ctx));
		if (link === null) return kept;
		const change = { session: link.sessionId, through: link.through };
		await durable.commit(
			async (tx) => void Object.assign(await tx.doc(SessionDoc, conversation), change),
			BACKGROUND_CONTEXT,
		);
		return { ...kept, ...change };
	}

	async #keep(conversation: ConversationId, change: Partial<Kept>): Promise<void> {
		const { durable } = this.#pi();
		const { session, through } = await durable.commit(async (tx) => {
			const doc = await tx.doc(SessionDoc, conversation);
			Object.assign(doc, change);
			return { ...doc };
		}, BACKGROUND_CONTEXT);
		const link = { sessionId: session, through, isMain: conversation === ROOT_CONVERSATION_ID };
		await this.#links((links, ctx) => links.keep(link, ctx));
	}
}
