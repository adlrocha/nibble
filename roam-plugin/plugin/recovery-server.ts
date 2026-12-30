// Owner-only nibble history and native recovery orchestration on the server.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
	type Ctx,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	type Static,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ClaudeStore } from "./claude-store.ts";
import { nibblePlugin } from "./plugin.ts";
import { NibbleCli, type NibbleSessionRecord } from "./recovery-cli.ts";
import { NibbleCatalog, type RecoveryResult, SessionImporter } from "./recovery-contract.ts";
import { RecoveryStore, serveRecoveryStore } from "./recovery-store.ts";
import { importedEntriesError, readTranscript, transcriptPreview } from "./recovery-transcript.ts";

/** More recoveries than anyone makes. */
const ALL = 10_000;
const BY = { kind: "plugin", plugin: nibblePlugin.name } as const;

/**
 * The chat that has each of `records` already, if one does: Pi's own, a Claude session's, or one recovered before. A
 * deleted chat counts for nothing, so a Pi Roam session that lost its own is found in what it was recovered into.
 */
async function chatsOf(
	records: readonly NibbleSessionRecord[],
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Map<string, WorkspaceId>> {
	// Pi Roam's sessions are kept under their own ids.
	const own = records
		.filter(({ agent }) => agent === "roam")
		.map(({ sessionId }) => ({ sessionId, workspace: sessionId as WorkspaceId }));
	const claude = (await (await ctx.get(ClaudeStore, {})).list({}, ctx)).filter(
		({ isMain, isGone }) => isMain && !isGone,
	);
	const recovered = (await (await ctx.get(RecoveryStore, {})).recoveries.all.page({}, ALL, ctx)).items;
	const wanted = new Set(records.map(({ sessionId }) => sessionId));
	const found = [...own, ...claude, ...recovered].filter(({ sessionId }) => wanted.has(sessionId));
	const chats = new Map<string, WorkspaceId>();
	if (found.length === 0) return chats;
	const workspaces = [...new Set(found.map(({ workspace }) => workspace))];
	const there = new Set(
		(await (await ctx.get(Things, {})).archivedOf({ workspaces }, ctx)).map(({ workspace }) => workspace),
	);
	for (const { sessionId, workspace } of found)
		if (there.has(workspace) && !chats.has(sessionId)) chats.set(sessionId, workspace);
	return chats;
}

function listed(record: NibbleSessionRecord, chat: WorkspaceId | undefined) {
	return {
		agent: record.agent,
		sessionId: record.sessionId,
		title: record.title,
		summary: record.summary,
		workspace: record.workspace,
		hostWorkspace: record.hostWorkspace,
		updatedAt: record.updatedAt,
		sizeBytes: record.sizeBytes,
		chat: chat ?? null,
		...(record.matches === undefined ? {} : { matches: record.matches }),
	};
}

async function sourceFile(path: string): Promise<void> {
	if (!isAbsolute(path)) throw invalid("args", `nibble: the transcript path is not absolute: ${path}`);
	try {
		if (!(await stat(path)).isFile()) throw invalid("args", `nibble: transcript is not a file: ${path}`);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			throw invalid("args", `nibble: transcript no longer exists: ${path}`);
		throw error;
	}
}

async function sourceFolder(folder: string): Promise<void> {
	if (!isAbsolute(folder)) throw invalid("args", `nibble: the host checkout is not an absolute path: ${folder}`);
	try {
		if (!(await stat(folder)).isDirectory())
			throw invalid("args", `nibble: host checkout is not a folder: ${folder}`);
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT")
			throw invalid("args", `nibble: restore the original checkout before recovering this session: ${folder}`);
		throw error;
	}
}

/** Adds the catalog remote to the existing nibble server facet. */
export function serveNibbleCatalog(host: FacetHost<PiRoamPrincipal>, cli = new NibbleCli()): void {
	serveRecoveryStore(host);
	/** Recoveries under way: another of the same session waits, and finds the chat this one made. */
	const running = new Map<string, Promise<unknown>>();
	const recover = async (
		sessionId: string,
		principal: PiRoamPrincipal | null,
		ctx: Ctx<PiRoamPrincipal>,
	): Promise<Static<typeof RecoveryResult>> => {
		const record = await cli.info(sessionId);
		// Another tab may have recovered it since this one listed it.
		const chat = (await chatsOf([record], ctx)).get(sessionId);
		if (chat !== undefined) return { session: chat, entries: 0, warnings: [] };
		await sourceFile(record.path);
		// Do not leave an empty session behind for an unreadable or unsupported transcript.
		const parsed = await readTranscript(record.path, record.agent);
		const malformed = importedEntriesError(parsed.entries);
		if (malformed !== undefined) throw invalid("args", `nibble: ${malformed}`);
		if (record.hostWorkspace !== null) await sourceFolder(record.hostWorkspace);
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		let location: { kind: "folder"; location: { machine: MachineId; folder: string } } | null = null;
		if (record.hostWorkspace !== null) {
			const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
			location = { kind: "folder", location: { machine, folder: record.hostWorkspace } };
		}
		const title = record.title.trim() || `${record.agent} ${record.sessionId.slice(0, 8)}`;
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: `Recovered: ${title}`.slice(0, 200),
				input: { location },
				by: principal?.kind === "person" ? { kind: "person", person: principal.person } : BY,
			},
			ctx,
		);
		const session = sessionOf(made.workspace);
		const importer = await ctx.get(SessionImporter, { session });
		// The catalog's owner has Configure on the session it just made. Only structured entries cross to the worker.
		const imported = await importer.write!(
			{
				entries: parsed.entries.map((entry) => ({
					sourceId: entry.sourceId,
					kind: entry.kind,
					model: entry.model === undefined ? undefined : [...entry.model],
					firstKeptId: entry.firstKeptId,
					edits: entry.edits?.map((edit) => ({ ...edit })),
				})),
			},
			ctx,
		);
		await (await ctx.get(RecoveryStore, {})).put({ sessionId, workspace: made.workspace }, ctx);
		return {
			session: made.workspace,
			entries: imported.entries,
			warnings: [...parsed.warnings, ...imported.warnings],
		};
	};
	host.serve(
		NibbleCatalog,
		(_params, principal, _admitted, _self) => ({
			search: async ({ query, limit }, ctx) => {
				const records = await cli.search(query, limit);
				const chats = await chatsOf(records, ctx);
				return records.map((record) => listed(record, chats.get(record.sessionId)));
			},
			preview: async ({ sessionId }) => {
				const record = await cli.info(sessionId);
				await sourceFile(record.path);
				const preview = transcriptPreview(await readTranscript(record.path, record.agent));
				return { ...preview, warnings: [...preview.warnings] };
			},
			recover: async ({ sessionId }, ctx) => {
				for (let before = running.get(sessionId); before !== undefined; before = running.get(sessionId))
					await before;
				const { promise, resolve } = Promise.withResolvers<void>();
				running.set(sessionId, promise);
				try {
					return await recover(sessionId, principal, ctx);
				} finally {
					running.delete(sessionId);
					resolve();
				}
			},
		}),
		{ admit: admitOwner },
	);
}
