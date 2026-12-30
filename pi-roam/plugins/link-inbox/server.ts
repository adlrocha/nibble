// The link-inbox plugin on the server: the store, the two kinds, and the inbox object the app reads.
// A saved link's pipeline (fetch content, then summarize) runs as one persisted job per link on a server-local
// pipeline object, started at the make and by Retry. Progress lands in the store, so pages see each step live and a
// restart resumes the run. Model calls authorize as the caller; the pipeline's calls run as the plugin (trusted
// server code), with the owner's model providers.

import { createHash } from "node:crypto";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	defineFacet,
	epochNow,
	type FacetHost,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	reportError,
	str,
	uuidv7,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { admitOwner, makeThing, OneThing, Things, thingAs, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions } from "@earendil-works/pi-roam/v1/server/providers";
import {
	Inbox,
	type InboxSettingsId,
	InboxSettingsKind,
	LINKS_MAX,
	type LinkId,
	LinkKind,
	type LinkRow,
} from "./contract.ts";
import { assertPublicUrl, fetchLink } from "./fetch.ts";
import * as model from "./model.ts";
import { linkInboxPlugin } from "./plugin.ts";
import { LinksStore, serveStore } from "./store.ts";

/** The pipeline object: one job per link, kept across restarts. Server-local; the kinds and the inbox start runs. */
const Pipeline = linkInboxPlugin.local("pipeline", {
	version: 1,
	params: {},
	members: {
		/** Starts (or dedupes) a link's fetch + summary run. */
		start: method(obj({ link: str(), fullThread: opt(str()) }), nul()),
	},
});

/** The pipeline job's args and result. Version 2 added the run id (v1 runs map to one `legacy` run). */
const PipelineJob = linkInboxPlugin.job("run", {
	version: 2,
	args: obj({ link: str(), fullThread: opt(str()), run: str() }),
	result: obj({}),
	accepts: {
		1: {
			args: (old: { link: string; fullThread?: string }) => ({ ...old, run: "legacy" }),
			result: (old: Record<string, never>) => old,
		},
	},
	persist: { resume: "rerun" },
});

export default defineFacet((host) => {
	serveStore(host);
	servePipeline(host);
	serveInbox(host);
	thingServer(host, LinkKind, {
		implement: ({ thing, workspace, self }) => {
			const store = self.get(LinksStore, {});
			const access = {
				providers: thingAs(self, ModelProvider),
				things: self.get(Things, {}),
				definitions: self.registry(ModelDefinitions),
			};
			const row = self.liveQuery(store.links.one, { link: thing }, { first: 1 });
			return {
				link: () =>
					self.derive([row], ([{ rows }]) => {
						if (rows[0] === undefined)
							throw new PluginError(linkInboxPlugin.id("no-row"), "This link has no row yet.");
						return rows[0];
					}),
				fetch: async ({ fullThread }, ctx) => {
					const pipeline = await ctx.get(Pipeline, {});
					try {
						await pipeline.start({ link: thing, fullThread: fullThread === 1 ? "yes" : undefined }, ctx);
					} finally {
						pipeline.release();
					}
					return null;
				},
				summarize: async ({ model: requested }, ctx) => {
					const current = await readRow(store, thing, ctx);
					if (current.source === undefined)
						throw new PluginError(
							linkInboxPlugin.id("no-source"),
							"Fetch this link's content before summarizing.",
						);
					const settings = await readSettings(ctx);
					const resolved = await model.resolveModel(workspace, settings, requested ?? undefined, access, ctx);
					const markdown = await model.summarize(current, settings ?? EMPTY_SETTINGS, resolved, access, ctx);
					const summary = {
						id: uuidv7(),
						markdown,
						model: modelLabelOf(resolved),
						thinking: resolved.choice.thinking ?? undefined,
						promptVersion: (settings ?? EMPTY_SETTINGS).promptVersion,
						createdAt: epochNow(),
					};
					await store.appendSummary({ link: thing, summary }, ctx);
					return { summary: summary.id };
				},
				preferSummary: async ({ summary }, ctx) => {
					await store.preferSummary({ link: thing, summary }, ctx);
					return null;
				},
				ask: async ({ question, model: requested }, ctx) => {
					const current = await readRow(store, thing, ctx);
					if (current.source === undefined)
						throw new PluginError(
							linkInboxPlugin.id("no-source"),
							"Fetch this link's content before asking about it.",
						);
					const turn = { id: uuidv7(), question, status: "answering", askedAt: epochNow() };
					if (!(await store.appendTurn({ link: thing, turn }, ctx)))
						throw new PluginError(
							linkInboxPlugin.id("thread-full"),
							"This thread is full; start a new link to keep digging.",
						);
					try {
						const settings = await readSettings(ctx);
						const resolved = await model.resolveModel(workspace, settings, requested ?? undefined, access, ctx);
						const answer = await model.answer(current, question, resolved, access, ctx);
						await store.updateTurn(
							{ link: thing, turn: turn.id, status: "answered", answer, model: modelLabelOf(resolved) },
							ctx,
						);
					} catch (error) {
						reportError(`link-inbox: answering ${thing} failed`, error, BACKGROUND_CONTEXT);
						await store.updateTurn(
							{ link: thing, turn: turn.id, status: "failed", error: messageOf(error) },
							ctx,
						);
					}
					return { turn: turn.id };
				},
				setSource: async ({ source }, ctx) => {
					const current = await readRow(store, thing, ctx);
					await store.update(
						{
							link: thing,
							source,
							fetch: { ...current.fetch, status: "fetched", fetcher: "manual", error: undefined },
						},
						ctx,
					);
					return null;
				},
				setArchived: async ({ archived }, ctx) => {
					await store.update({ link: thing, archived }, ctx);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await assertPublicUrl(input.url);
			await (await ctx.get(LinksStore, {})).start(
				{
					link: thing,
					url: input.url,
					note: input.note,
					createdAt: epochNow(),
					fetch: { status: "pending" },
				},
				ctx,
			);
		},
		made: async ({ thing }, ctx) => {
			const pipeline = await ctx.get(Pipeline, {});
			try {
				await pipeline.start({ link: thing }, ctx);
			} finally {
				pipeline.release();
			}
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(LinksStore, {})).clear({ link: thing }, ctx);
		},
	});
	thingServer(host, InboxSettingsKind, {
		implement: ({ thing, self }) => {
			const store = self.get(LinksStore, {});
			const row = self.liveQuery(store.settingsOf.one, { settings: thing }, { first: 1 });
			return {
				settings: () =>
					self.derive([row], ([{ rows }]) => {
						if (rows[0] === undefined)
							throw new PluginError(linkInboxPlugin.id("no-row"), "The inbox settings have no row yet.");
						return rows[0].value;
					}),
				setModel: async ({ model }, ctx) => {
					await store.setModel({ settings: thing, model }, ctx);
					return null;
				},
				setPrompt: async ({ prompt }, ctx) => {
					const current = (await store.readSettings({ settings: thing }, ctx))?.value;
					await store.setPrompt(
						{ settings: thing, prompt, promptVersion: (current?.promptVersion ?? 0) + 1 },
						ctx,
					);
					return null;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await (await ctx.get(LinksStore, {})).startSettings({ settings: thing, value: input.settings }, ctx);
		},
	});
});

/** Serves the pipeline object: its job fetches a link's content and writes a first summary. */
function servePipeline(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Pipeline, (_params, self) => {
		const things = self.get(Things, {});
		const access = {
			providers: thingAs(self, ModelProvider),
			things: self.get(Things, {}),
			definitions: self.registry(ModelDefinitions),
		};
		const job = self.job(PipelineJob, {
			run: async ({ link, fullThread, run }, ctx) => {
				const pi = await things.pi({}, ctx);
				await runPipeline(link as LinkId, pi, fullThread === "yes", run, access, ctx);
				return {};
			},
		});
		return {
			start: async ({ link, fullThread }, ctx) => {
				// One run id per start: its summary and run record commit together, so a crash's replay stops.
				await job.start({ link, fullThread, run: uuidv7() }, ctx, { key: link });
				return null;
			},
		};
	});
}

/** One pipeline run: fetch the content, write it, then summarize it. Failures land on the row, never silently. */
async function runPipeline(
	link: LinkId,
	pi: WorkspaceId,
	fullThread: boolean,
	run: string,
	access: model.ProviderAccess,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const store = await ctx.get(LinksStore, {});
	try {
		if (await store.runDone({ link, run }, ctx)) return;
		const current = await readRow(store, link, ctx);
		await store.update({ link, fetch: { ...current.fetch, status: "fetching", error: undefined } }, ctx);
		let fetched: Awaited<ReturnType<typeof fetchLink>>;
		try {
			fetched = await fetchLink(current.url, { fullThread });
		} catch (error) {
			await store.writeFetched({ link, fetch: { status: "failed", error: messageOf(error) } }, ctx);
			await store.finishRun({ link, run }, ctx);
			return;
		}
		const nextFetch = {
			status: "fetched",
			fetcher: fetched.fetcher,
			title: fetched.title,
			author: fetched.author,
			fetchedAt: epochNow(),
			threadAvailable: fetched.threadAvailable,
		};
		// A manual source edit made while the fetch was out wins over the fetched text.
		await store.writeFetched({ link, fetch: nextFetch, source: fetched.text, ifSource: current.source ?? null }, ctx);
		const row = await readRow(store, link, ctx);
		try {
			const settings = await readSettings(ctx);
			const resolved = await model.resolveModel(pi, settings, undefined, access, ctx);
			const summaryKey = pipelineSummaryId(row, settings ?? EMPTY_SETTINGS, modelLabelOf(resolved));
			if (row.summaries.some((each) => each.id === summaryKey)) {
				await store.finishRun({ link, run }, ctx);
				return;
			}
			// The summary describes the source that actually landed (a manual edit that won, when there was one).
			const markdown = await model.summarize(
				{ ...row, fetch: nextFetch },
				settings ?? EMPTY_SETTINGS,
				resolved,
				access,
				ctx,
			);
			const summary = {
				id: summaryKey,
				markdown,
				model: modelLabelOf(resolved),
				thinking: resolved.choice.thinking ?? undefined,
				promptVersion: (settings ?? EMPTY_SETTINGS).promptVersion,
				createdAt: epochNow(),
			};
			await store.appendSummary({ link, summary, key: summaryKey, run }, ctx);
		} catch (error) {
			reportError(`link-inbox: summarizing ${link} failed`, error, BACKGROUND_CONTEXT);
			// The content is saved; only the summary failed, and Re-summarize redoes it alone.
			await store.update(
				{ link, fetch: { ...nextFetch, error: `Content saved, but the summary failed: ${messageOf(error)}` } },
				ctx,
			);
			await store.finishRun({ link, run }, ctx);
		}
	} finally {
		store.release();
	}
}

/** Serves the inbox object: the app's list and the capture box's save. */
function serveInbox(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Inbox,
		(_params, _principal, _admitted, self) => {
			const store = self.get(LinksStore, {});
			const things = self.get(Things, {});
			const links = self.list("links", [[store.list.all, {}]], { first: LINKS_MAX });
			return {
				links: links.value,
				search: async ({ query }, ctx) => {
					const rows = (await store.links.all.page({}, LINKS_MAX, ctx)).items;
					const words = query.toLowerCase();
					return rows
						.filter(
							(row) =>
								row.url.toLowerCase().includes(words) ||
								(row.note ?? "").toLowerCase().includes(words) ||
								(row.fetch.title ?? "").toLowerCase().includes(words) ||
								(row.fetch.author ?? "").toLowerCase().includes(words) ||
								row.summaries.some((summary) => summary.markdown.toLowerCase().includes(words)),
						)
						.map((row) => row.link as LinkId);
				},
				add: async ({ url, note }, ctx) => {
					await assertPublicUrl(url);
					const workspace = await things.pi({}, ctx);
					const made = await makeThing(
						things,
						LinkKind,
						{
							workspace,
							name: nameOf(url, note),
							input: { url, note },
							by: { kind: "plugin", plugin: linkInboxPlugin.name },
						},
						ctx,
					);
					return { link: made.thing };
				},
			};
		},
		{ admit: admitOwner, accepts: { 1: {} } },
	);
}

/** The settings as stored now (undefined while their seed hasn't committed), for a model call. Read once, never waited on. */
async function readSettings(ctx: Ctx<PiRoamPrincipal>) {
	const one = await ctx.get(OneThing, { kind: InboxSettingsKind.name });
	try {
		const id = one.thing.value;
		if (id === undefined) return undefined;
		const store = await ctx.get(LinksStore, {});
		try {
			return (await store.readSettings({ settings: id as InboxSettingsId }, ctx))?.value;
		} finally {
			store.release();
		}
	} finally {
		one.release();
	}
}

/** One link's row, present. */
async function readRow(store: StoreRef, link: LinkId, ctx: Ctx<PiRoamPrincipal>): Promise<LinkRow> {
	const row = await store.read({ link }, ctx);
	if (row === null) throw new PluginError(linkInboxPlugin.id("no-row"), "This link has no row.");
	return row;
}

/** The store as the kinds and the pipeline call it. */
type StoreRef = Reference<typeof LinksStore>;

const EMPTY_SETTINGS = { model: null, prompt: "", promptVersion: 1 } as const;

/** A link's thing name: its note, else the URL's host and path. */
function nameOf(url: string, note: string | undefined): string {
	if (note !== undefined && note.trim().length > 0) return note.trim().slice(0, 80);
	try {
		const parsed = new URL(url);
		return `${parsed.hostname.replace(/^www\./, "")}${parsed.pathname}`.slice(0, 80);
	} catch {
		return url.slice(0, 80);
	}
}

/**
 * The pipeline summary's deterministic id: the same link content, model, prompt and prompt version give the same id,
 * so a persisted run retried after a crash skips the summary it already wrote (no duplicate, no second model call).
 */
function pipelineSummaryId(
	row: LinkRow,
	settings: { prompt: string; promptVersion: number },
	modelLabel: string,
): string {
	const hash = createHash("sha256");
	hash.update(row.url);
	hash.update("\n");
	hash.update(row.source ?? "");
	hash.update("\n");
	hash.update(modelLabel);
	hash.update(settings.prompt);
	hash.update(String(settings.promptVersion));
	return hash.digest("hex").slice(0, 40);
}

function modelLabelOf(resolved: model.ResolvedModel): string {
	return `${resolved.choice.provider}/${resolved.choice.model}`;
}

function messageOf(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
