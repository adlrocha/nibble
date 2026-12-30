// Owner-only nibble history and native recovery orchestration on the server.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { type FacetHost, invalid, type PiRoamPrincipal, sessionOf } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { nibblePlugin } from "./plugin.ts";
import { NibbleCli, type NibbleSessionRecord } from "./recovery-cli.ts";
import { NibbleCatalog, SessionImporter } from "./recovery-contract.ts";
import { importedEntriesError, readTranscript, transcriptPreview } from "./recovery-transcript.ts";

const BY = { kind: "plugin", plugin: nibblePlugin.name } as const;

function listed(record: NibbleSessionRecord) {
	return {
		agent: record.agent,
		sessionId: record.sessionId,
		title: record.title,
		summary: record.summary,
		workspace: record.workspace,
		hostWorkspace: record.hostWorkspace,
		updatedAt: record.updatedAt,
		sizeBytes: record.sizeBytes,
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
	host.serve(
		NibbleCatalog,
		(_params, principal, _admitted, _self) => ({
			search: async ({ query, limit }) => (await cli.search(query, limit)).map(listed),
			preview: async ({ sessionId }) => {
				const record = await cli.info(sessionId);
				await sourceFile(record.path);
				const preview = transcriptPreview(await readTranscript(record.path, record.agent));
				return { ...preview, warnings: [...preview.warnings] };
			},
			recover: async ({ sessionId }, ctx) => {
				const record = await cli.info(sessionId);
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
				return {
					session: made.workspace,
					entries: imported.entries,
					warnings: [...parsed.warnings, ...imported.warnings],
				};
			},
		}),
		{ admit: admitOwner },
	);
}
