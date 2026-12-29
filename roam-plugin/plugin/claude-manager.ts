// Reconciles native sessions and serializes lifecycle operations per conversation. Failed discovery preserves the last
// good snapshot; resume never guesses that an active or unknown conversation is safe to start again.
import { type Ctx, invalid } from "@earendil-works/pi-roam/v1";
import type { ClaudeCli, NativeSession } from "./claude-cli.ts";
import type { ClaudeRecord, ClaudeSessionId } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";

export type DirectoryHooks = {
	adopt(session: NativeSession, ctx: Ctx): Promise<void>;
	prune(present: ReadonlySet<string>, ctx: Ctx): Promise<void>;
	thingFor(sessionId: string, ctx: Ctx): Promise<ClaudeSessionId | undefined>;
};

const RESUMABLE = new Set(["done", "failed", "stopped"]);

/** Native session directory and lifecycle guard. */
export class ClaudeManager {
	#records: ReadonlyMap<string, ClaudeRecord> = new Map();
	#revision = 0;
	#polling: Promise<void> = Promise.resolve();
	readonly #queues = new Map<string, Promise<unknown>>();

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
		for (const session of sessions) await this.hooks.adopt(session, ctx);
		await this.hooks.prune(new Set(sessions.map(({ sessionId }) => sessionId)), ctx);
		this.#revision += 1;
		this.#records = new Map(sessions.map((session) => [session.sessionId, { ...session, revision: this.#revision }]));
		this.changed(this.#records);
	}

	/** Starts and reconciles a new native session, returning the Pi wrapper adopted for its preselected UUID. */
	async start(
		input: { sessionId: string; cwd: string; prompt: string; name?: string },
		ctx: Ctx,
	): Promise<ClaudeSessionId> {
		return this.#one(input.sessionId, async () => {
			await this.cli.start(input);
			for (let attempt = 0; attempt < 20; attempt++) {
				await this.poll(ctx);
				const thing = await this.hooks.thingFor(input.sessionId, ctx);
				if (thing !== undefined) return thing;
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			throw new Error("Claude started, but its native session has not appeared in the roster yet");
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
			await this.poll(ctx);
		});
	}

	async stop(sessionId: string, ctx: Ctx): Promise<void> {
		return this.#one(sessionId, async () => {
			const sessions = await this.cli.list();
			const session = sessions.find((row) => row.sessionId === sessionId);
			if (session === undefined || session.state === "done" || session.state === "stopped") return;
			await this.cli.stop(session);
			await this.poll(ctx);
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
