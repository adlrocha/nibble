// Reconciles native sessions and serializes lifecycle operations per conversation. Failed discovery preserves the last
// good snapshot; resume never guesses that an active or unknown conversation is safe to start again.
import { type Ctx, invalid, reportError } from "@earendil-works/pi-roam/v1";
import type { ClaudeCli } from "./claude-cli.ts";
import type { ClaudeRecord, ClaudeSessionId } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";
import { transcriptActivityAt, transcriptAnsweredAt } from "./claude-transcript.ts";

export type DirectoryHooks = {
	prepare(sessionId: string, name: string, ctx: Ctx): Promise<ClaudeSessionId | undefined>;
	publish?(records: ReadonlyMap<string, ClaudeRecord>, ctx: Ctx): Promise<void>;
	abandon(thing: ClaudeSessionId, ctx: Ctx): Promise<void>;
	archive(record: ClaudeRecord, ctx: Ctx): Promise<void>;
	prune(present: ReadonlySet<string>, ctx: Ctx): Promise<void>;
};

const RESUMABLE = new Set(["done", "failed", "stopped"]);
const ACTIVE = new Set(["working", "blocked"]);
const RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Whether a native session belongs in the active dashboard without an explicit restore. */
export function visibleClaudeSession(state: string, activityAt: number, now = Date.now()): boolean {
	return ACTIVE.has(state) || activityAt >= now - RECENT_WINDOW_MS;
}

/** Native session directory and lifecycle guard. */
export class ClaudeManager {
	#records: ReadonlyMap<string, ClaudeRecord> = new Map();
	#revision = 0;
	#polling: Promise<void> = Promise.resolve();
	readonly #queues = new Map<string, Promise<unknown>>();
	readonly #pendingStarts = new Set<string>();
	readonly #failedTranscripts = new Set<string>();
	readonly #restored = new Set<string>();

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
		this.#revision += 1;
		const nextRecords = new Map<string, ClaudeRecord>();
		for (const session of sessions) {
			const previous = this.#records.get(session.sessionId);
			let modified: number | undefined;
			let transcriptAnswered = previous?.answeredAt ?? 0;
			try {
				modified = await transcriptActivityAt(session.sessionId);
				transcriptAnswered = await transcriptAnsweredAt(session.sessionId);
				this.#failedTranscripts.delete(session.sessionId);
			} catch (error) {
				// One oversized or changing transcript must not stop every other session's roster and facts.
				if (!this.#failedTranscripts.has(session.sessionId))
					reportError(`nibble: could not read Claude transcript ${session.sessionId}`, error, ctx);
				this.#failedTranscripts.add(session.sessionId);
				modified = previous?.activityAt;
			}
			const changedAt =
				previous === undefined && !ACTIVE.has(session.state)
					? session.startedAt
					: previous?.state === session.state
						? (previous.activityAt ?? 0)
						: Date.now();
			const activityAt = Math.max(modified ?? 0, transcriptAnswered, changedAt);
			const answeredAt = Math.max(
				previous?.answeredAt ?? 0,
				transcriptAnswered,
				session.state === "blocked" ? activityAt : 0,
			);
			nextRecords.set(session.sessionId, { ...session, revision: this.#revision, activityAt, answeredAt });
		}
		const visible = new Set(
			sessions
				.filter((session) => {
					const record = nextRecords.get(session.sessionId)!;
					return this.#restored.has(session.sessionId) || visibleClaudeSession(session.state, record.activityAt);
				})
				.map(({ sessionId }) => sessionId),
		);
		for (const session of sessions)
			if (visible.has(session.sessionId)) await this.hooks.prepare(session.sessionId, session.name, ctx);
		for (const sessionId of visible) this.#pendingStarts.delete(sessionId);
		for (const sessionId of this.#pendingStarts) visible.add(sessionId);
		await this.hooks.prune(visible, ctx);
		this.#records = nextRecords;
		this.changed(this.#records);
		await this.hooks.publish?.(this.#records, ctx);
	}

	/** Archives the Pi entry, with removal settled before a queued restore can run. */
	async archive(sessionId: string, ctx: Ctx): Promise<void> {
		return this.#one(sessionId, async () => {
			const record = this.#records.get(sessionId);
			if (record === undefined) throw invalid("args", `claude: ${sessionId} is not in the native roster`);
			this.#restored.delete(sessionId);
			await this.hooks.archive(record, ctx);
		});
	}

	/** Adopts an archived conversation again after its archive record was cleared. */
	async restore(sessionId: string, name: string, ctx: Ctx): Promise<ClaudeSessionId> {
		return this.#one(sessionId, async () => {
			this.#restored.add(sessionId);
			const thing = await this.hooks.prepare(sessionId, name, ctx);
			if (thing === undefined) throw invalid("args", `claude: ${sessionId} is still archived`);
			return thing;
		});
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
				const prepared = await this.hooks.prepare(input.sessionId, input.name ?? "Claude Code", ctx);
				if (prepared === undefined) throw invalid("args", `claude: ${input.sessionId} is archived`);
				thing = prepared;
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
