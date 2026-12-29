// Reconciles native sessions and serializes lifecycle operations per conversation. Failed discovery preserves the last
// good snapshot; resume never guesses that an active or unknown conversation is safe to start again.
import { type Ctx, invalid } from "@earendil-works/pi-roam/v1";
import type { ClaudeCli } from "./claude-cli.ts";
import type { ClaudeRecord, ClaudeSessionId } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";

export type DirectoryHooks = {
	prepare(sessionId: string, name: string, ctx: Ctx): Promise<ClaudeSessionId>;
	abandon(thing: ClaudeSessionId, ctx: Ctx): Promise<void>;
	prune(present: ReadonlySet<string>, ctx: Ctx): Promise<void>;
};

const RESUMABLE = new Set(["done", "failed", "stopped"]);

/** Native session directory and lifecycle guard. */
export class ClaudeManager {
	#records: ReadonlyMap<string, ClaudeRecord> = new Map();
	#revision = 0;
	#polling: Promise<void> = Promise.resolve();
	readonly #queues = new Map<string, Promise<unknown>>();
	readonly #pendingStarts = new Set<string>();

	readonly cli: ClaudeCli;
	readonly hooks: DirectoryHooks;

	constructor(
		cli: ClaudeCli,
		hooks: DirectoryHooks,
		changed: (records: ReadonlyMap<string, ClaudeRecord>) => void = () => {},
	) {
		this.cli = cli;
		this.hooks = hooks;
		this.changed = changed;
	}

	readonly changed: (records: ReadonlyMap<string, ClaudeRecord>) => void;

	get records(): ReadonlyMap<string, ClaudeRecord> {
		return this.#records;
	}

	/** Adopts a complete roster, then removes only Pi wrappers whose native rows disappeared. */
	async poll(ctx: Ctx): Promise<void> {
		const run = this.#polling.then(() => this.#poll(ctx));
		this.#polling = run.catch(() => {});
		return run;
	}

	async #poll(ctx: Ctx): Promise<void> {
		const sessions = await this.cli.list();
		for (const session of sessions) await this.hooks.prepare(session.sessionId, session.name, ctx);
		const present = new Set(sessions.map(({ sessionId }) => sessionId));
		for (const sessionId of present) this.#pendingStarts.delete(sessionId);
		for (const sessionId of this.#pendingStarts) present.add(sessionId);
		await this.hooks.prune(present, ctx);
		this.#revision += 1;
		this.#records = new Map(sessions.map((session) => [session.sessionId, { ...session, revision: this.#revision }]));
		this.changed(this.#records);
	}

	/** Starts after persisting the preselected UUID's wrapper, so a later discovery failure cannot invite a duplicate. */
	async start(
		input: { sessionId: string; cwd: string; prompt: string; name?: string },
		ctx: Ctx,
	): Promise<ClaudeSessionId> {
		return this.#one(input.sessionId, async () => {
			this.#pendingStarts.add(input.sessionId);
			let thing: ClaudeSessionId;
			try {
				thing = await this.hooks.prepare(input.sessionId, input.name ?? "Claude Code", ctx);
			} catch (error) {
				this.#pendingStarts.delete(input.sessionId);
				throw error;
			}
			try {
				await this.cli.start(input);
			} catch (error) {
				this.#pendingStarts.delete(input.sessionId);
				await this.hooks.abandon(thing, ctx);
				throw error;
			}
			// The wrapper already exists and is returned to the person. A failed roster read retries on the normal poll.
			await this.poll(ctx).catch(() => {});
			return thing;
		});
	}

	/** Resumes only an ended conversation. Active or unknown states are refused before invoking the CLI. */
	async resume(sessionId: string, prompt: string, ctx: Ctx): Promise<void> {
		return this.#one(sessionId, async () => {
			const sessions = await this.cli.list();
			const session = sessions.find((row) => row.sessionId === sessionId);
			if (session === undefined || !RESUMABLE.has(session.state)) {
				throw invalid("args", `claude: ${sessionId} is active or unavailable`, {
					message: messages.message("resumeRefusal"),
				});
			}
			await this.cli.resume(session, prompt);
			await this.poll(ctx).catch(() => {});
		});
	}

	async stop(sessionId: string, ctx: Ctx): Promise<void> {
		return this.#one(sessionId, async () => {
			const sessions = await this.cli.list();
			const session = sessions.find((row) => row.sessionId === sessionId);
			if (session === undefined || session.state === "done" || session.state === "stopped") return;
			await this.cli.stop(session);
			await this.poll(ctx).catch(() => {});
		});
	}

	/** One operation at a time for a conversation; a rejected operation does not poison its queue. */
	async #one<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
		const run = (this.#queues.get(sessionId) ?? Promise.resolve()).then(operation);
		this.#queues.set(
			sessionId,
			run.then(
				() => undefined,
				() => undefined,
			),
		);
		return run;
	}
}
