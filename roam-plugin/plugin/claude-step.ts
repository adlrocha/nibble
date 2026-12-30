// The step tool: a tool call of Claude's as a call of Pi's. Claude makes it with its own tools; this waits for what came
// of it, and asks people what Claude asks before it goes on. Only Claude's provider makes these calls,
// and one of its own: where to work, asked before Claude starts.
import {
	BACKGROUND_CONTEXT,
	type Context,
	type JsonObject,
	obj,
	type RegistryValue,
	type RequestId,
	reportError,
	SessionRequestWrites,
	str,
} from "@earendil-works/pi-roam/v1";
import {
	type ConversationId,
	chord,
	RequestSettled,
	raiseAsAgents,
	type WorkerRuntime,
	withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import { defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { answerAsk, asksOf, type ClaudeAsk } from "./claude-asks.ts";
import { type ClaudeAnswered, type ClaudeAsked, ClaudeAsks, STEP_TOOL } from "./claude-contract.ts";
import { FOLDER_STEP } from "./claude-folder.ts";
import { askedOf, codeOf, decisionOf } from "./claude-steps.ts";
import { type ClaudeTurn, sleep } from "./claude-turn.ts";

const LOOK_MS = 300;
/** While a person is asked, how often it is looked whether the terminal answered. */
const ASKED_LOOK_MS = 1_000;
/** How long Claude may take to write a step's result once its session is idle or gone. */
const LOST_MS = 10_000;

type Asked = { readonly request: RequestId; readonly ask: string };

const failed = (text: string) => ({
	output: [{ type: "text" as const, text }],
	structuredOutput: text,
	isError: true,
});

/** The folder of a chat Claude Code can't start in. */
export type Folders = {
	/** What a person is asked. */
	readonly ask: (conversation: ConversationId) => Promise<ClaudeAsked>;
	/** Moves the chat to the folder somebody chose, if it is one; says what came of it. */
	readonly move: (conversation: ConversationId, written: string) => Promise<string>;
};

export function claudeStepTool(
	runtime: RegistryValue<WorkerRuntime>,
	turnOf: (conversation: ConversationId) => Promise<ClaudeTurn | undefined>,
	interrupt: (conversation: ConversationId) => Promise<void>,
	/** Hears how many questions wait for a person: Pi must keep the session's worker for them. */
	waiting: (count: number) => void,
	folders: Folders,
) {
	const withdraw = async (request: RequestId): Promise<void> => {
		const { session, host } = runtime.value;
		const own = withChordHost(host, BACKGROUND_CONTEXT);
		try {
			await chord(async (ctx) => (await ctx.get(SessionRequestWrites, { session })).withdraw({ request }, ctx), own);
		} catch (error) {
			// Settled meanwhile, or the session is going: only the card would stay.
			reportError("nibble: a question of Claude's could not be withdrawn", error, own);
		}
	};
	/**
	 * Withdraws `asked` once the terminal answered it, which wakes its step. The step itself can't look: a sleep with a
	 * deadline would refuse the person's answer after it.
	 */
	const watched = new Set<RequestId>();
	const watch = (sessionId: string, { request, ask }: Asked): void => {
		if (watched.has(request)) return;
		watched.add(request);
		waiting(watched.size);
		void (async () => {
			while (watched.has(request)) {
				await sleep(ASKED_LOOK_MS);
				if (!watched.has(request) || (await asksOf(sessionId)).some(({ id }) => id === ask)) continue;
				unwatch(request);
				await withdraw(request);
			}
		})().catch((error: unknown) => {
			unwatch(request);
			reportError("nibble: Claude's questions could not be read", error, BACKGROUND_CONTEXT);
		});
	};
	const unwatch = (request: RequestId): void => {
		if (watched.delete(request)) waiting(watched.size);
	};
	return defineTool({
		name: STEP_TOOL,
		direct: true,
		description:
			"A step of Claude Code, or the question where it should work. Only the Claude Code provider makes these calls.",
		parameters: obj({ step: str(), tool: str(), title: str(), kind: str(), file: str() }),
		structuredOutputSchema: str(),
		execute: async ({ step, tool }, api, context) => {
			if (tool === FOLDER_STEP) {
				const asked = api.checkpoint as Asked | undefined;
				if (asked === undefined) {
					const input = await folders.ask(api.conversationId);
					const why = "Claude Code can't start in this chat's folder.";
					const { request } = await raiseAsAgents(ClaudeAsks, { input, why }, context);
					return sleepOn({ request, ask: step });
				}
				const settled = await api.readSignal(RequestSettled, asked.request, context);
				if (settled?.kind !== "value") return sleepOn(asked);
				const { status, result } = settled.value;
				const answer = status === "resolved" ? (result as ClaudeAnswered) : undefined;
				if (answer?.allow !== true) return failed("No folder was chosen.");
				const text = await folders.move(api.conversationId, answer.answers[0] ?? "");
				return { output: [{ type: "text" as const, text }], structuredOutput: text };
			}
			const turn = await turnOf(api.conversationId);
			if (turn === undefined) return failed("The Claude Code session behind this step is gone.");
			// After a restart nothing else says that its turn goes on, and Stop must reach it.
			turn.begin();
			const call = turn.call(step) ?? { id: step, name: tool, input: undefined };
			const details: JsonObject = codeOf(tool, call.input);
			let asked = api.checkpoint as Asked | undefined;
			if (asked === undefined && call.input !== undefined) await api.details(details, context);
			// Pi takes one question for each step: what a subagent asks after that shows under a step of its own.
			let hasAsked = asked !== undefined;
			const signal = context.abortSignal;
			const since = Date.now();
			for (;;) {
				signal?.throwIfAborted();
				await turn.pump();
				const result = turn.results.get(step);
				if (result !== undefined) {
					turn.finished(step);
					const output = [{ type: "text" as const, text: result.text }];
					return { output, structuredOutput: result.text, isError: result.isError, details };
				}
				if (asked !== undefined) {
					const settled = await api.readSignal(RequestSettled, asked.request, context);
					const { ask: id, request } = asked;
					const ask = (await asksOf(turn.sessionId)).find((one) => one.id === id);
					if (settled?.kind === "value") {
						unwatch(request);
						const { status, result: said } = settled.value;
						if (ask !== undefined)
							await answerAsk(
								ask,
								decisionOf(ask, status === "resolved" ? (said as ClaudeAnswered) : undefined),
							);
						asked = undefined;
						continue;
					}
					watch(turn.sessionId, asked);
					return sleepOn({ request, ask: id });
				}
				const ask = await turn.claim(call);
				const input = ask === undefined ? undefined : askedOf(ask);
				if (ask !== undefined && input !== undefined) {
					if (hasAsked) {
						turn.release(ask);
						return goesOn(details);
					}
					hasAsked = true;
					asked = await raise(ask, input, context);
					continue;
				}
				await checkAlive(turn, since);
				await sleep(LOOK_MS);
			}
		},
		cancel: async (_args, api) => {
			await interrupt(api.conversationId);
			const asked = api.checkpoint as Asked | undefined;
			if (asked === undefined) return;
			unwatch(asked.request);
			await withdraw(asked.request);
		},
	});
}

/** Waits for a person, however long that takes. */
const sleepOn = (asked: Asked) => ({
	kind: "sleep" as const,
	checkpoint: { ...asked },
	signals: [RequestSettled.key(asked.request)],
});

const goesOn = (details: JsonObject) => ({
	output: [{ type: "text" as const, text: "Claude asks something else below." }],
	structuredOutput: "Claude asks something else below.",
	details,
});

async function raise(ask: ClaudeAsk, input: NonNullable<ReturnType<typeof askedOf>>, context: Context): Promise<Asked> {
	const { request } = await raiseAsAgents(ClaudeAsks, { input, why: "Claude asks before it goes on." }, context);
	return { request, ask: ask.id };
}

/** A session that ended, or was interrupted in its terminal, writes no result any more. */
async function checkAlive(turn: ClaudeTurn, since: number): Promise<void> {
	if (Date.now() - Math.max(since, turn.movedAt) < LOST_MS) return;
	const session = await turn.session();
	if (session?.isWorking === true) return;
	throw new Error("Claude Code stopped before this step was done.");
}
