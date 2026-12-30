// The link-inbox store: one row per saved link (its content, summaries and thread) and one row for the seeded
// settings. Server code of this plugin only: it checks no caller (the things layer admits them). Rows are keyed by
// thing id, so they go with their thing (`deleted` clears them).

import {
	arr,
	bool,
	EpochMs,
	epochNow,
	eq,
	type FacetHost,
	int,
	json,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	type Tx,
	union,
} from "@earendil-works/pi-roam/v1";
import { ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import {
	FetchState,
	InboxSettings,
	InboxSettingsId,
	LinkId,
	LinkRow,
	SUMMARIES_MAX,
	Summary,
	THREAD_TURNS_MAX,
	Turn,
	TurnStatus,
} from "./contract.ts";
import { linkInboxPlugin } from "./plugin.ts";

/** One link's row: the shape of `LinkRow`, kept whole per write of one of its parts. */
const Rows = linkInboxPlugin.table("links", {
	version: 1,
	columns: {
		link: LinkId,
		url: str(),
		note: opt(str()),
		createdAt: EpochMs,
		archived: int(),
		source: opt(str()),
		fetch: json(FetchState, { version: 1 }),
		summaries: json(arr(Summary), { version: 1 }),
		thread: json(arr(Turn), { version: 1 }),
	},
	key: ["link"],
});

/** Pipeline runs that finished (summary and this record commit together): a retried run stops here. */
const Runs = linkInboxPlugin.table("runs", {
	version: 1,
	columns: { link: LinkId, run: str(), doneAt: EpochMs },
	key: ["link", "run"],
});

/** The inbox settings' one row (the seeded settings thing). */
const Settings = linkInboxPlugin.table("settings", {
	version: 1,
	columns: { settings: InboxSettingsId, value: json(InboxSettings, { version: 1 }) },
	key: ["settings"],
});

/** Every link's row, its named queries and every write. */
export const LinksStore = linkInboxPlugin.local("store", {
	version: 3,
	params: {},
	members: {
		/** One link's full row. */
		links: queries(LinkRow, { one: obj({ link: LinkId }) }),
		/** The inbox's lightweight list: the same rows without their full source text. */
		list: queries(LinkRow, { all: obj({}) }),
		/** What a search looks through: full summaries, without the source text and thread. */
		searched: queries(LinkRow, { all: obj({}) }),
		/** The settings row of the seeded settings thing. */
		settingsOf: queries(obj({ value: InboxSettings }), { one: obj({ settings: InboxSettingsId }) }),
		/** Starts a link's row at its make. */
		start: method(obj({ link: LinkId, url: str(), note: opt(str()), createdAt: EpochMs, fetch: FetchState }), nul()),
		/** Reads one link's row (`null` while it has none). */
		read: method(obj({ link: LinkId }), union([LinkRow, nul()])),
		/** Reads the settings (`null` before their seed commits). */
		readSettings: method(obj({ settings: InboxSettingsId }), union([obj({ value: InboxSettings }), nul()])),
		/** Writes only the parts given, on the row as it is now: two different writes never undo each other. */
		update: method(
			obj({
				link: LinkId,
				source: opt(str()),
				fetch: opt(FetchState),
				archived: opt(int()),
			}),
			nul(),
		),
		/**
		 * Adds a summary on the latest row (never a stale array); `key` dedupes a pipeline's retried run. False, with
		 * nothing written, when the link's text is no longer `source`, the text that was summarized.
		 */
		appendSummary: method(
			obj({ link: LinkId, summary: Summary, source: opt(str()), key: opt(str()), run: opt(str()) }),
			bool(),
		),
		/** Whether pipeline run `run` of a link already finished (its summary and run record committed). */
		runDone: method(obj({ link: LinkId, run: str() }), bool()),
		/** Marks a run finished without a summary (a failed fetch): a crash's replay stops here too. Nothing for a deleted link. */
		finishRun: method(obj({ link: LinkId, run: str() }), nul()),
		/** Marks one summary preferred, on the latest row. */
		preferSummary: method(obj({ link: LinkId, summary: str() }), nul()),
		/** Adds a turn on the latest row; answers false when the thread is full. */
		appendTurn: method(obj({ link: LinkId, turn: Turn }), bool()),
		/** Writes one turn's outcome on the latest row (a turn another call added meanwhile is kept). */
		updateTurn: method(
			obj({
				link: LinkId,
				turn: str(),
				status: TurnStatus,
				answer: opt(str()),
				model: opt(str()),
				error: opt(str()),
			}),
			nul(),
		),
		/** Fails every turn asked before `before` that still waits for its answer: a restart ended what wrote it. */
		failStaleTurns: method(obj({ before: EpochMs, error: str() }), nul()),
		/**
		 * Lands a fetch on the latest row: its metadata always; its text only when the source is still
		 * `ifSource` (undefined: the run started with none), so a manual edit made during the fetch wins.
		 */
		writeFetched: method(
			obj({ link: LinkId, fetch: FetchState, source: opt(str()), ifSource: opt(union([str(), nul()])) }),
			nul(),
		),
		/** Writes the settings' model only. */
		setModel: method(obj({ settings: InboxSettingsId, model: ModelChoiceOrNull }), nul()),
		/** Writes the settings' prompt and raises its version. */
		setPrompt: method(obj({ settings: InboxSettingsId, prompt: str() }), nul()),
		/** Seeds the settings row. */
		startSettings: method(obj({ settings: InboxSettingsId, value: InboxSettings }), nul()),
		/** Removes a link's row and its runs. Safe to repeat. */
		clear: method(obj({ link: LinkId }), nul()),
	},
});

/** Serves `LinksStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LinksStore, (_params, self) => {
		const rows = self.table(Rows);
		const runs = self.table(Runs);
		const settings = self.table(Settings);
		return {
			links: self.queries(
				rows,
				{
					map: (row) => ({
						link: row.link,
						url: row.url,
						note: row.note,
						createdAt: row.createdAt,
						archived: row.archived,
						source: row.source,
						fetch: row.fetch,
						summaries: row.summaries,
						thread: row.thread,
					}),
					reads: ["link", "url", "note", "createdAt", "archived", "source", "fetch", "summaries", "thread"],
				},
				{
					one: ({ link }: { link: LinkId }) => query(Rows).where((row) => eq(row.link, link)),
				},
			),
			list: self.queries(
				rows,
				{
					map: (row) => {
						const preferred = row.summaries.find((summary) => summary.preferred === 1) ?? row.summaries[0];
						return {
							link: row.link,
							url: row.url,
							note: row.note,
							createdAt: row.createdAt,
							archived: row.archived,
							fetch: row.fetch,
							summaries:
								preferred === undefined ? [] : [{ ...preferred, markdown: preferred.markdown.slice(0, 320) }],
							thread: [],
						};
					},
					reads: ["link", "url", "note", "createdAt", "archived", "fetch", "summaries"],
				},
				{ all: (_args: Record<string, never>) => query(Rows).orderBy((row) => row.createdAt, "desc") },
			),
			searched: self.queries(
				rows,
				{
					map: ({ link, url, note, createdAt, archived, fetch, summaries }) => ({
						link,
						url,
						note,
						createdAt,
						archived,
						fetch,
						summaries,
						thread: [],
					}),
					reads: ["link", "url", "note", "createdAt", "archived", "fetch", "summaries"],
				},
				{ all: (_args: Record<string, never>) => query(Rows).orderBy((row) => row.createdAt, "desc") },
			),
			settingsOf: self.queries(
				settings,
				{ map: ({ value }) => ({ value }), reads: ["value"] },
				{
					one: ({ settings: id }: { settings: InboxSettingsId }) =>
						query(Settings).where((row) => eq(row.settings, id)),
				},
			),
			start: ({ link, url, note, createdAt, fetch }, ctx) =>
				self.tx(async (tx) => {
					tx.put(rows, { link, url, note, createdAt, archived: 0, fetch, summaries: [], thread: [] });
					return null;
				}, ctx),
			read: ({ link }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					return row === undefined ? null : { ...row };
				}, ctx),
			readSettings: ({ settings: id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(settings, { settings: id });
					return row === undefined ? null : { value: row.value };
				}, ctx),
			update: ({ link, ...parts }, ctx) =>
				self.tx(async (tx) => {
					await patch(tx, rows, link, parts);
					return null;
				}, ctx),
			appendSummary: ({ link, summary, source, key, run }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					if (row === undefined || row.source !== source) return false;
					const id = key ?? summary.id;
					if (row.summaries.some((each) => each.id === id)) return true;
					const next = [{ ...summary, id }, ...row.summaries].slice(0, SUMMARIES_MAX);
					tx.update(rows, { link }, { summaries: next, fetch: { ...row.fetch, error: undefined } });
					if (run !== undefined) tx.put(runs, { link, run, doneAt: epochNow() });
					return true;
				}, ctx),
			runDone: ({ link, run }, ctx) => self.tx(async (tx) => (await tx.get(runs, { link, run })) !== undefined, ctx),
			finishRun: ({ link, run }, ctx) =>
				self.tx(async (tx) => {
					if ((await tx.get(rows, { link })) !== undefined) tx.put(runs, { link, run, doneAt: epochNow() });
					return null;
				}, ctx),
			preferSummary: ({ link, summary }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					if (row === undefined) return null;
					tx.update(
						rows,
						{ link },
						{
							summaries: row.summaries.map((each) => ({
								...each,
								preferred: each.id === summary ? 1 : undefined,
							})),
						},
					);
					return null;
				}, ctx),
			appendTurn: ({ link, turn }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					if (row === undefined || row.thread.length >= THREAD_TURNS_MAX) return false;
					tx.update(rows, { link }, { thread: [...row.thread, turn] });
					return true;
				}, ctx),
			updateTurn: ({ link, turn, ...outcome }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					if (row === undefined) return null;
					tx.update(
						rows,
						{ link },
						{
							thread: row.thread.map((each) =>
								each.id === turn ? { ...each, error: undefined, ...outcome } : each,
							),
						},
					);
					return null;
				}, ctx),
			failStaleTurns: ({ before, error }, ctx) =>
				self.tx(async (tx) => {
					const isStale = (turn: Turn) => turn.status === "answering" && turn.askedAt < before;
					for await (const { link, thread } of tx.rows(rows, query(Rows))) {
						if (!thread.some(isStale)) continue;
						tx.update(
							rows,
							{ link },
							{
								thread: thread.map((turn) =>
									isStale(turn) ? { ...turn, status: "failed" as const, error } : turn,
								),
							},
						);
					}
					return null;
				}, ctx),
			writeFetched: ({ link, fetch, source, ifSource }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, { link });
					if (row === undefined) return null;
					const writeSource = source !== undefined && (row.source ?? null) === (ifSource ?? null);
					tx.update(rows, { link }, { fetch: { ...row.fetch, ...fetch }, ...(writeSource ? { source } : {}) });
					return null;
				}, ctx),
			setModel: ({ settings: id, model }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(settings, { settings: id });
					if (row !== undefined) tx.update(settings, { settings: id }, { value: { ...row.value, model } });
					return null;
				}, ctx),
			setPrompt: ({ settings: id, prompt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(settings, { settings: id });
					if (row !== undefined)
						tx.update(
							settings,
							{ settings: id },
							{ value: { ...row.value, prompt, promptVersion: row.value.promptVersion + 1 } },
						);
					return null;
				}, ctx),
			startSettings: ({ settings: id, value }, ctx) =>
				self.tx(async (tx) => {
					tx.put(settings, { settings: id, value });
					return null;
				}, ctx),
			clear: ({ link }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, { link });
					tx.deleteWhere(runs, (run) => eq(run.link, link));
					return null;
				}, ctx),
		};
	});
}

/** Applies the given parts of a link's row, in the transaction (no whole-row setter: parts only). */
async function patch(
	tx: Tx,
	rows: import("@earendil-works/pi-roam/v1").TableOf<typeof Rows>,
	link: LinkId,
	parts: {
		readonly source?: string | undefined;
		readonly fetch?: FetchState;
		readonly archived?: number;
	},
): Promise<void> {
	const row = await tx.get(rows, { link });
	if (row === undefined) return;
	// The key column never changes: only the parts given.
	const next: Partial<Omit<typeof row, "link">> = {};
	if (parts.source !== undefined) next.source = parts.source;
	if (parts.fetch !== undefined) next.fetch = parts.fetch;
	if (parts.archived !== undefined) next.archived = parts.archived;
	tx.update(rows, { link }, next);
}
