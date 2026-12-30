// Native Claude sessions as chats. One started in a terminal gets a Pi session with its history, and each turn typed
// there later is put into that chat, where Claude's provider follows it. Archiving a chat leaves its native session
// alone; deleting it takes a background session off Claude's list too, and its transcript always stays.
import { stat } from "node:fs/promises";
import {
	type Ctx,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, People, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import type { ClaudeCli, NativeSession } from "./claude-cli.ts";
import { CLAUDE_NAME, type ClaudeLink, DEFAULT_MODEL } from "./claude-contract.ts";
import { finishedIn, type HistoryEntry, historyOf } from "./claude-history.ts";
import { ClaudeLog, type LoggedEvent, logPath } from "./claude-log.ts";
import { PROMPT_MAX } from "./claude-prompt.ts";
import { ClaudeStore } from "./claude-store.ts";
import { nibblePlugin } from "./plugin.ts";
import { SessionImporter } from "./recovery-contract.ts";

/** A session that ended longer ago isn't brought in by itself: Nibble sessions finds it. */
const RECENT_MS = 24 * 60 * 60 * 1000;
/** A chat's worker tells of a session it just started well within this. */
const NEW_MS = 15_000;
/** How long a chat may take to be seen at work after its worker typed something. */
const HOLD_MS = 20_000;

/** How often a history that doesn't go in is tried, over about half an hour. */
const HISTORY_TRIES = 12;
/** The pause after the `tries`th failure; `undefined`: enough, and the chat goes on without what it lacks. */
export const historyPause = (tries: number): number | undefined =>
	tries < HISTORY_TRIES ? 1_000 * 2 ** (tries - 1) : undefined;

type Call = Ctx<PiRoamPrincipal>;
/** What each look needs, held once for all of them. */
type Services = {
	readonly things: Reference<typeof Things>;
	readonly people: Reference<typeof People>;
	readonly store: Reference<typeof ClaudeStore>;
	readonly device: Reference<typeof OneThing>;
};

export async function mirrorServices(ctx: Call): Promise<Services> {
	return {
		things: await ctx.get(Things, {}),
		people: await ctx.get(People, {}),
		store: await ctx.get(ClaudeStore, {}),
		device: await ctx.get(OneThing, { kind: ThisDevice.name }),
	};
}

export class ClaudeMirror {
	readonly #cli: ClaudeCli;
	readonly #sizes = new Map<string, number>();
	readonly #held = new Map<WorkspaceId, number>();
	readonly #typed = new Map<WorkspaceId, string>();
	readonly #failed = new Set<string>();
	/** Histories that didn't go in: how often, and until when they rest. */
	readonly #pauses = new Map<string, { readonly tries: number; readonly until: number }>();

	constructor(cli: ClaudeCli) {
		this.#cli = cli;
	}

	/** A chat's worker is about to type; the message that is in the chat because somebody typed it in the terminal. */
	hold(workspace: WorkspaceId): string | null {
		this.#held.set(workspace, Date.now());
		const typed = this.#typed.get(workspace) ?? null;
		// For one delivery: the same words written in Pi later are a message of their own.
		this.#typed.delete(workspace);
		return typed;
	}

	/** One look at all of Claude's sessions; one that fails doesn't hold up the others. */
	async look(services: Services, provider: ProviderId, mirrors: boolean, ctx: Call): Promise<void> {
		const { things, store } = services;
		// The roster first: a session started from Pi since has its link by now, and isn't taken for a new one.
		const roster = await this.#cli.list();
		const links = await store.list({}, ctx);
		const present = new Set(
			(await things.archivedOf({ workspaces: [...new Set(links.map(({ workspace }) => workspace))] }, ctx)).map(
				({ workspace, archived }) => `${workspace}:${archived}`,
			),
		);
		const bySession = new Map(links.map((link) => [link.sessionId, link]));
		const old = new Set((await store.oldArchived.all.page({}, 10_000, ctx)).items.map(({ sessionId }) => sessionId));
		const listed = new Set(roster.map(({ sessionId }) => sessionId));
		for (const link of links)
			if (
				!link.isGone &&
				!listed.has(link.sessionId) &&
				!["true", "false"].some((is) => present.has(`${link.workspace}:${is}`))
			)
				// Its chat was deleted and Claude doesn't list it: if somebody takes it up again, it is theirs.
				await store.put({ ...link, isGone: true }, ctx);
		for (const native of roster) {
			const link = bySession.get(native.sessionId);
			try {
				if (link === undefined) {
					if (mirrors && !old.has(native.sessionId)) await this.#bring(native, provider, services, ctx);
				} else if (present.has(`${link.workspace}:false`)) {
					if (link.isMain && !link.isGone) {
						if (link.isPending) await this.#fill(link, store, ctx);
						else await this.#follow(native, link, services, ctx);
					}
				} else if (!link.isGone && !present.has(`${link.workspace}:true`))
					await this.#remove(native, link, store, ctx);
				this.#failed.delete(native.sessionId);
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				// Told once, not every few seconds.
				if (!this.#failed.has(native.sessionId))
					reportError(`nibble: Claude session ${native.sessionId} could not be shown`, error, ctx);
				this.#failed.add(native.sessionId);
			}
		}
	}

	async #bring(
		native: NativeSession,
		provider: ProviderId,
		{ things, store, device }: Services,
		ctx: Call,
	): Promise<void> {
		if (Date.now() - native.startedAt < NEW_MS) return;
		const path = await logPath(native.sessionId);
		if (path === undefined) return;
		if (native.pid === undefined && Date.now() - (await stat(path)).mtimeMs > RECENT_MS) return;
		if ((await stat(native.cwd).catch(() => undefined))?.isDirectory() !== true) return;
		const events = await new ClaudeLog(native.sessionId).read();
		if (!events.some(({ event }) => event.kind === "prompt")) return;
		const finished = finishedIn(events, native.isWorking);
		const machine = device.thing.value as MachineId;
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: await things.pi({}, ctx),
				name: native.name.slice(0, 200),
				input: {
					model: { provider, model: DEFAULT_MODEL, thinking: "off" },
					location: { kind: "folder", location: { machine, folder: native.cwd } },
				},
				by: { kind: "plugin", plugin: nibblePlugin.name },
			},
			ctx,
		);
		// Linked before its history: whatever fails after this, the next look knows of the chat and what it lacks.
		const link: ClaudeLink = {
			sessionId: native.sessionId,
			workspace,
			through: finished.at(-1)?.to ?? 0,
			isMain: true,
			isGone: false,
			isPending: true,
		};
		await store.put(link, ctx);
		await this.#fill(link, store, ctx);
	}

	/** Puts a new chat's history in, or what is missing of it. The chat stays the same: somebody may use it already. */
	async #fill(link: ClaudeLink, store: Reference<typeof ClaudeStore>, ctx: Call): Promise<void> {
		const { sessionId, workspace, through } = link;
		const before = this.#pauses.get(sessionId);
		if (before !== undefined && Date.now() < before.until) return;
		try {
			const events = await new ClaudeLog(sessionId).read();
			const entries = historyOf(events.filter(({ to }) => to <= through));
			// Done as well where somebody wrote in the chat first: older entries can't go in after that.
			if (entries.length > 0) await this.#import(workspace, entries, ctx);
		} catch (error) {
			const tries = (before?.tries ?? 0) + 1;
			const pause = historyPause(tries);
			if (pause !== undefined) {
				this.#pauses.set(sessionId, { tries, until: Date.now() + pause });
				throw error;
			}
			if (ctx.abortSignal?.aborted === true) throw error;
			reportError(`nibble: Claude session ${sessionId} is shown without its whole history`, error, ctx);
		}
		this.#pauses.delete(sessionId);
		// The chat may have gone on meanwhile, and its link with it.
		const now = await store.of({ workspace }, ctx);
		if (now?.isPending === true) await store.put({ ...now, isPending: false }, ctx);
		await store.bring({ workspace, at: Date.now() }, ctx);
	}

	async #import(workspace: WorkspaceId, entries: HistoryEntry[], ctx: Call): Promise<void> {
		const importer = await ctx.get(SessionImporter, { session: sessionOf(workspace) });
		try {
			await importer.write!({ entries, resumes: true }, ctx);
		} finally {
			// Held, it would keep the chat's worker running.
			importer.release();
		}
	}

	/** Puts a turn typed in the terminal into the chat, once the chat is idle. */
	async #follow(
		native: NativeSession,
		link: ClaudeLink,
		{ things, people, store }: Services,
		ctx: Call,
	): Promise<void> {
		const { workspace, sessionId } = link;
		const path = await logPath(sessionId);
		if (path === undefined) return;
		const { size } = await stat(path);
		if (size <= link.through || this.#sizes.get(sessionId) === size) return;
		const isHeld = () => Date.now() - (this.#held.get(workspace) ?? 0) < HOLD_MS;
		const [facts] = await things.factsOf({ rows: [workspace] }, ctx);
		if (isHeld() || (facts?.summary as { readonly run?: string } | null)?.run === "busy") return;
		// Read again: the chat may have gone on since the list was.
		const through = (await store.of({ workspace }, ctx))?.through ?? link.through;
		const prompt = turnIn(await new ClaudeLog(sessionId, through).read(), native.isWorking);
		if (prompt === undefined) {
			this.#sizes.set(sessionId, size);
			return;
		}
		if (isHeld()) return;
		const { person, name } = await people.owner({}, ctx);
		const text = prompt.text.slice(0, PROMPT_MAX);
		this.#typed.set(workspace, text);
		const control = await ctx.get(SessionControl, { session: sessionOf(workspace) });
		try {
			await control.send!(
				{
					text,
					author: prompt.byPerson
						? { kind: "person", person, name }
						: { kind: "plugin", plugin: nibblePlugin.name, name: CLAUDE_NAME },
					requestId: `claude-${sessionId}-${prompt.id}`.slice(0, 200),
				},
				ctx,
			);
		} finally {
			control.release();
		}
		this.#held.set(workspace, Date.now());
	}

	/** Its chat was deleted: it is let go of once, and stays alone if somebody takes it up again in a terminal. */
	async #remove(
		native: NativeSession,
		link: ClaudeLink,
		store: Reference<typeof ClaudeStore>,
		ctx: Call,
	): Promise<void> {
		// One open in a terminal is somebody's window: it stays.
		if (native.id !== undefined && native.pid !== undefined) await this.#cli.stop(native.id);
		await store.put({ ...link, isGone: true }, ctx);
		// Refused where its worktree has work that isn't committed: then it stays on Claude's list.
		if (native.id !== undefined) await this.#cli.remove(native.id);
	}
}

/** The first turn in `events` that is worth a chat's: not a command Claude Code only ran for itself. */
export function turnIn(events: readonly LoggedEvent[], isWorking: boolean) {
	for (const [at, { event }] of events.entries()) {
		if (event.kind !== "prompt") continue;
		const rest = events.slice(at + 1);
		const next = rest.findIndex((one) => one.event.kind === "prompt");
		const own = next < 0 ? rest : rest.slice(0, next);
		if (own.some((one) => one.event.kind === "text" || one.event.kind === "tool")) return event;
		if (next < 0 && isWorking && !own.some((one) => one.event.kind === "end")) return event;
	}
	return undefined;
}
