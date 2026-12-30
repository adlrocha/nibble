// Copies the session's conversations to nibble's sessions folder while its worker is open. The files themselves say how
// far each copy got, so a worker started later catches up on whatever an earlier one missed.

import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { awaitWithContext, type Context, contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type ConversationRecord,
	type Cursor,
	type EntryId,
	ROOT_CONVERSATION_ID,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { CLAUDE_API } from "./claude-contract.ts";
import { serveClaudeEngine } from "./claude-engine.ts";
import { nibblePlugin } from "./plugin.ts";
import { serveSessionImporter } from "./recovery-worker.ts";
import { sessionsRoot, Transcript } from "./transcript.ts";

export default defineFacet((host, facet) => {
	serveSessionImporter(host);
	serveClaudeEngine(host, facet);
	contribute(host, nibblePlugin.id("copier"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const busy = self.writable(0);
		// Keeps the worker from stopping halfway through a copy.
		self.contribute(WorkerBusy, busy);
		self.onLive(async (ctx) => {
			const copier = new Copier(runtime.value.session, (count) => busy.set(count));
			const opened = await harness.watch(ctx);
			try {
				opened.start(async () => copier.attach(harness.value));
				copier.attach(harness.value);
				await copier.run(ctx);
			} catch (error) {
				if (!ctx.abortSignal?.aborted) throw error;
			} finally {
				copier.detach();
				await opened.stop();
			}
		});
	});
});

type Conversation = NonNullable<Awaited<ReturnType<OpenHarness["durable"]["conversation"]>>>;

const PAGE = 32;
const RETRY_MS = 5000;

class Copier {
	readonly #session: string;
	readonly #busy: (count: number) => void;
	readonly #files = new Map<ConversationId, Transcript>();
	/** Conversations nobody but Claude Code has answered in, and how far that was looked. */
	readonly #claudes = new Map<ConversationId, number>();
	#harness: OpenHarness | undefined;
	#observation: { detach(): void } | undefined;
	#wake = Promise.withResolvers<void>();

	constructor(session: string, busy: (count: number) => void) {
		this.#session = session;
		this.#busy = busy;
	}

	attach(harness: OpenHarness | undefined): void {
		this.detach();
		this.#harness = harness;
		this.#observation = harness?.durable.observeCommits({
			advance: ({ changes }) => {
				if (changes.some((change) => change.type === "entry")) this.#wake.resolve();
			},
			end: () => {},
		});
		this.#wake.resolve();
	}

	detach(): void {
		this.#observation?.detach();
		this.#observation = undefined;
		this.#harness = undefined;
	}

	/**
	 * Copies after every change. A failed copy is tried once more, then waits for the next change: retrying for good would
	 * keep the worker from ever stopping.
	 */
	async run(context: Context): Promise<void> {
		for (;;) {
			await awaitWithContext(this.#wake.promise, context);
			this.#wake = Promise.withResolvers();
			if (await this.#pass(context)) continue;
			await delay(RETRY_MS, undefined, { signal: context.abortSignal });
			await this.#pass(context);
		}
	}

	/** Copies what is new in every conversation; whether all went well. One that fails doesn't hold up the others. */
	async #pass(context: Context): Promise<boolean> {
		const harness = this.#harness;
		if (harness === undefined || harness.closing) return true;
		let copied = true;
		const failed = (error: unknown) => {
			if (context.abortSignal?.aborted) throw error;
			if (harness.closing) return;
			copied = false;
			reportError("nibble: copying the session failed", error, context);
		};
		this.#busy(1);
		try {
			let cursor: Cursor | undefined;
			do {
				const page = await harness.durable.commit((tx) => tx.scanConversations({}, PAGE, cursor), context);
				for (const record of page.items) {
					try {
						await this.#copy(harness, record, context);
					} catch (error) {
						// The file may hold half of a write: read it again before going on.
						this.#files.delete(record.id);
						failed(error);
					}
				}
				cursor = page.next;
			} while (cursor !== undefined);
		} catch (error) {
			failed(error);
		} finally {
			if (!context.abortSignal?.aborted) this.#busy(0);
		}
		return copied;
	}

	async #copy(harness: OpenHarness, record: ConversationRecord, context: Context): Promise<void> {
		const conversation = await harness.durable.conversation(record.id, context);
		if (conversation === undefined) return;
		const newest = (await conversation.entries({}, 1, undefined, context)).items[0]?.id ?? 0;
		const file = await this.#file(record.id);
		if (file.through > newest) await file.startOver();
		// A fork's inherited messages are in the conversation it came from.
		const inherited = record.parent?.at ?? 0;
		if (Math.max(file.through, inherited) >= newest) return;
		if (file.through === 0 && !(await this.#isPis(conversation, inherited, context))) return;
		const cwd = (await harness.location(conversationKey(record.id), context))?.folder ?? "";
		for (;;) {
			const minEntryId = (Math.max(file.through, inherited) + 1) as EntryId;
			const page = await conversation.entries({ minEntryId, order: "ascending" }, PAGE, undefined, context);
			if (page.items.length === 0) return;
			await file.append(page.items, cwd);
		}
	}

	/**
	 * Whether a model of Pi's has answered in it. What only Claude Code answered is in Claude's own transcript, which
	 * nibble reads already: a copy would list the session twice.
	 */
	async #isPis(conversation: Conversation, inherited: number, context: Context): Promise<boolean> {
		for (;;) {
			const from = this.#claudes.get(conversation.id) ?? inherited;
			const query = { minEntryId: (from + 1) as EntryId, order: "ascending" } as const;
			const { items } = await conversation.entries(query, PAGE, undefined, context);
			const last = items.at(-1);
			if (last === undefined) return false;
			const answers = items.flatMap(({ model }) => (model ?? []).filter((message) => message.role === "assistant"));
			if (answers.some(({ api }) => api !== CLAUDE_API)) return true;
			this.#claudes.set(conversation.id, last.id);
		}
	}

	async #file(conversation: ConversationId): Promise<Transcript> {
		const known = this.#files.get(conversation);
		if (known !== undefined && (await known.unchanged())) return known;
		// The root conversation goes by the session's id, so nibble and Pi Roam name the session alike.
		// nibble tells a subagent's copy from its session by the `-<conversation>` (`is_subagent_of` in src/session/mod.rs).
		const id = conversation === ROOT_CONVERSATION_ID ? this.#session : `${this.#session}-${conversation}`;
		const file = await Transcript.open(join(sessionsRoot(), this.#session), id);
		this.#files.set(conversation, file);
		return file;
	}
}
