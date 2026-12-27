// The link-inbox store: one row per saved link (its content, summaries and thread) and one row for the seeded
// settings. Server code of this plugin only: it checks no caller (the things layer admits them). Rows are keyed by
// thing id, so they go with their thing (`deleted` clears them).

import {
	arr,
	EpochMs,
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
import { FetchState, InboxSettings, LinkId, LinkRow, Summary, Turn } from "./contract.ts";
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

/** The inbox settings' one row (the seeded settings thing). */
const Settings = linkInboxPlugin.table("settings", {
	version: 1,
	columns: { settings: LinkId, value: json(InboxSettings, { version: 1 }) },
	key: ["settings"],
});

/** Every link's row, its named queries and every write. */
export const LinksStore = linkInboxPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** All links, newest first; one link's row (`one`). */
		links: queries(LinkRow, { all: obj({}), one: obj({ link: LinkId }) }),
		/** The settings row of the seeded settings thing. */
		settingsOf: queries(obj({ value: InboxSettings }), { one: obj({ settings: LinkId }) }),
		/** Starts a link's row at its make. */
		start: method(obj({ link: LinkId, url: str(), note: opt(str()), createdAt: EpochMs, fetch: FetchState }), nul()),
		/** Reads one link's row (`undefined` while it has none). */
		read: method(obj({ link: LinkId }), union([LinkRow, nul()])),
		/** Reads the settings (`undefined` before their seed commits). */
		readSettings: method(obj({ settings: LinkId }), union([obj({ value: InboxSettings }), nul()])),
		/** Writes only the parts given, on the row as it is now: two different writes never undo each other. */
		update: method(
			obj({
				link: LinkId,
				source: opt(str()),
				fetch: opt(FetchState),
				summaries: opt(arr(Summary)),
				thread: opt(arr(Turn)),
				archived: opt(int()),
			}),
			nul(),
		),
		/** Writes the settings' model only. */
		setModel: method(obj({ settings: LinkId, model: ModelChoiceOrNull }), nul()),
		/** Writes the settings' prompt and version only. */
		setPrompt: method(obj({ settings: LinkId, prompt: str(), promptVersion: int() }), nul()),
		/** Seeds the settings row. */
		startSettings: method(obj({ settings: LinkId, value: InboxSettings }), nul()),
		/** Removes a link's row. Safe to repeat. */
		clear: method(obj({ link: LinkId }), nul()),
	},
});

/** Serves `LinksStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(LinksStore, (_params, self) => {
		const rows = self.table(Rows);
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
					all: (_args: Record<string, never>) => query(Rows).orderBy((row) => row.createdAt, "desc"),
					one: ({ link }: { link: LinkId }) => query(Rows).where((row) => eq(row.link, link)),
				},
			),
			settingsOf: self.queries(
				settings,
				{ map: ({ value }) => ({ value }), reads: ["value"] },
				{ one: ({ settings: id }: { settings: LinkId }) => query(Settings).where((row) => eq(row.settings, id)) },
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
			setModel: ({ settings: id, model }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(settings, { settings: id });
					if (row !== undefined) tx.update(settings, { settings: id }, { value: { ...row.value, model } });
					return null;
				}, ctx),
			setPrompt: ({ settings: id, prompt, promptVersion }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(settings, { settings: id });
					if (row !== undefined)
						tx.update(settings, { settings: id }, { value: { ...row.value, prompt, promptVersion } });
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
		readonly summaries?: Summary[];
		readonly thread?: Turn[];
		readonly archived?: number;
	},
): Promise<void> {
	const row = await tx.get(rows, { link });
	if (row === undefined) return;
	// The key column never changes: only the parts given.
	const next: Partial<Omit<typeof row, "link">> = {};
	if (parts.source !== undefined) next.source = parts.source;
	if (parts.fetch !== undefined) next.fetch = parts.fetch;
	if (parts.summaries !== undefined) next.summaries = [...parts.summaries];
	if (parts.thread !== undefined) next.thread = [...parts.thread];
	if (parts.archived !== undefined) next.archived = parts.archived;
	tx.update(rows, { link }, next);
}
