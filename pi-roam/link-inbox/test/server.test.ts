// The link kind on the server: who gets what, the make's row and pipeline start, a failed fetch landing on the row
// (the link is kept, with the reason), source edits, archive, and the model-less failure paths a person can hit.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until, Workspace } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, type KindServer, kindServer, pluginFacet, within } from "@earendil-works/pi-roam/v1/testing";
import {
	DEFAULT_PROMPT,
	Inbox,
	type InboxSettingsId,
	InboxV1,
	LINKS_MAX,
	type LinkId,
	LinkKind,
	type LinkRow,
} from "../plugin/contract.ts";
import { linkInboxPlugin } from "../plugin/plugin.ts";
import server, { pipelineSummaryId } from "../plugin/server.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const PROVIDER_FACETS = Promise.all(
	["secrets", "auth", "providers"].map((name) => pluginFacet(builtInPlugin(name), "server", context)),
);

let k: KindServer<typeof LinkKind>;
beforeEach(async () => {
	k = await kindServer({ name: linkInboxPlugin.name, root: ROOT, server }, LinkKind, context, await PROVIDER_FACETS);
});
afterEach(() => k.close());

/** Makes a link as `ann` through the things layer (its make's input checked, its pipeline started). */
async function make(ann: Awaited<ReturnType<typeof k.person>>, url: string, note?: string) {
	return k.host.root(
		async (ctx) => {
			const pi = await ctx.get(Workspace, { workspace: k.pi });
			await until(pi.state, () => pi.makeThing !== undefined, within("Make in Pi", ctx));
			return (await pi.makeThing!({ kind: LinkKind.name, name: url, input: { url, note } }, ctx)).thing;
		},
		context,
		{ principal: ann },
	);
}

describe("saving", () => {
	it("makes a row with the URL and note, and a failed fetch keeps the link with its reason", async () => {
		const ann = await k.person("Ann");
		// `.invalid` never resolves (RFC 2606): the fetch fails fast without any network answer.
		const link = await make(ann, "https://nonexistent.invalid/post", "read this");
		await k.holding(ann, k.pi, link, async (ref, ctx) => {
			await until(ref.link!, (row) => row.fetch.status === "failed", within("the failed fetch", ctx));
			const row = ref.link!.value;
			assert.equal(row.url, "https://nonexistent.invalid/post");
			assert.equal(row.note, "read this");
			assert.equal(row.archived, 0);
			assert.ok((row.fetch.error ?? "").length > 0);
			assert.deepEqual(row.summaries, []);
		});
	});

	it("refuses a local address at the make, before anything is fetched", async () => {
		const ann = await k.person("Ann");
		await assert.rejects(make(ann, "http://127.0.0.1:8080/admin"));
	});

	it("bounds the inbox list and keeps full source only in the detail query", async () => {
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		let newest = "" as LinkId;
		for (let index = 0; index <= LINKS_MAX; index += 1) {
			const link = `link-${index}` as LinkId;
			newest = link;
			await store.start(
				{ link, url: `https://example.com/${index}`, createdAt: index as never, fetch: { status: "fetched" } },
				context,
			);
		}
		await store.update({ link: newest, source: "Full detail source." }, context);
		await store.appendSummary(
			{
				link: newest,
				source: "Full detail source.",
				summary: {
					id: "list-summary",
					markdown: "x".repeat(20_000),
					promptVersion: 1,
					createdAt: 1 as never,
					preferred: 1,
				},
			},
			context,
		);
		await store.appendSummary(
			{
				link: newest,
				source: "Full detail source.",
				summary: {
					id: "other-summary",
					markdown: "A different summary with a full needle beyond the preview.",
					promptVersion: 1,
					createdAt: 2 as never,
				},
			},
			context,
		);
		await store.appendTurn(
			{
				link: newest,
				turn: {
					id: "list-turn",
					question: "Question?",
					answer: "Answer.",
					status: "answered",
					askedAt: 1 as never,
				},
			},
			context,
		);
		const ann = await k.person("Ann");
		await k.things.setOwner({ person: ann.person, owner: true }, context);
		await k.host.root(
			async (ctx) => {
				const inbox = await ctx.get(Inbox, {});
				try {
					const listed = await inbox.links.watch(ctx);
					assert.equal(listed.value.rows.length, LINKS_MAX);
					assert.equal(listed.value.moreAfter, true);
					assert.equal(listed.value.rows[0]?.source, undefined);
					assert.equal(listed.value.rows[0]?.summaries[0]?.markdown.length, 320);
					assert.deepEqual(listed.value.rows[0]?.thread, []);
					await listed.stop();
					assert.deepEqual(await inbox.search({ query: "full needle" }, ctx), [newest]);
					const old = await ctx.get(InboxV1, {});
					try {
						const oldListed = await old.links.watch(ctx);
						assert.equal(oldListed.value.rows.length, LINKS_MAX);
						await oldListed.stop();
					} finally {
						old.release();
					}
				} finally {
					inbox.release();
				}
			},
			context,
			{ principal: ann },
		);
		const detail = await store.links.one.page({ link: newest }, 1, context);
		assert.equal(detail.items[0]?.source, "Full detail source.");
		assert.equal(
			detail.items[0]?.summaries.find((summary) => summary.id === "list-summary")?.markdown.length,
			20_000,
		);
		assert.equal(detail.items[0]?.thread.length, 1);
		store.release();
	});
});

describe("roles", () => {
	it("gives a Participant Write (which includes Read), a Viewer only Read", async () => {
		const ann = await k.person("Ann");
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		await k.role(k.pi, link, { kind: "person", person: ann.person }, "participant");
		await k.holding(ann, k.pi, link, async (ref) => {
			assert.notEqual(ref.ask, undefined);
			assert.notEqual(ref.link, undefined);
		});
		await k.role(k.pi, link, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, k.pi, link, async (ref) => {
			assert.equal(ref.ask, undefined);
			assert.notEqual(ref.link, undefined);
		});
	});
});

describe("editing", () => {
	it("a source edit marks the content fetched by hand; archive flips and flips back", async () => {
		const ann = await k.person("Ann");
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		await k.holding(ann, k.pi, link, async (ref, ctx) => {
			await ref.setSource!({ source: "The post's text, pasted by hand." }, ctx);
			await until(ref.link!, (row) => row.fetch.fetcher === "manual", within("the source edit", ctx));
			assert.equal(ref.link!.value.source, "The post's text, pasted by hand.");
			assert.equal(ref.link!.value.fetch.status, "fetched");
			await ref.setArchived!({ archived: 1 }, ctx);
			await until(ref.link!, (row) => row.archived === 1, within("archived", ctx));
			await ref.setArchived!({ archived: 0 }, ctx);
			await until(ref.link!, (row) => row.archived === 0, within("unarchived", ctx));
		});
	});

	it("asking without any model configured leaves the question on the thread with its failure", async () => {
		const ann = await k.person("Ann");
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		await k.holding(ann, k.pi, link, async (ref, ctx) => {
			await ref.setSource!({ source: "Some content." }, ctx);
			const { turn } = await ref.ask!({ question: "What does this say?" }, ctx);
			await until(
				ref.link!,
				(row) => row.thread.some((each) => each.id === turn && each.status === "failed"),
				within("the failed answer", ctx),
			);
			const kept = ref.link!.value.thread.find((each) => each.id === turn);
			assert.equal(kept?.question, "What does this say?");
			assert.ok((kept?.error ?? "").length > 0);
		});
	});

	it("keeps both questions when two are asked at once", async () => {
		const ann = await k.person("Ann");
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		await k.holding(ann, k.pi, link, async (ref, ctx) => {
			await ref.setSource!({ source: "Some content." }, ctx);
			const [first, second] = await Promise.all([
				ref.ask!({ question: "First question?" }, ctx),
				ref.ask!({ question: "Second question?" }, ctx),
			]);
			await until(
				ref.link!,
				(row) => row.thread.filter((each) => each.status !== "answering").length === 2,
				within("both answers settled", ctx),
			);
			const questions = ref.link!.value.thread.map((each) => each.question);
			assert.ok(questions.includes("First question?"), questions.join());
			assert.ok(questions.includes("Second question?"), questions.join());
			const ids = ref.link!.value.thread.map((each) => each.id);
			assert.ok(ids.includes(first.turn) && ids.includes(second.turn));
		});
	});

	it("a fetch landing after a manual source edit keeps the manual text", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		await store.writeFetched(
			{ link, fetch: { status: "fetched" }, source: "Fetched text.", ifSource: null },
			context,
		);
		assert.equal((await store.read({ link }, context))?.source, "Fetched text.");
		// The owner edits while another fetch is out: that fetch's landing must not overwrite the edit.
		await store.update({ link, source: "My manual edit." }, context);
		await store.writeFetched(
			{ link, fetch: { status: "fetched", fetcher: "web" }, source: "New fetched text.", ifSource: null },
			context,
		);
		assert.equal((await store.read({ link }, context))?.source, "My manual edit.");
	});

	it("drops a summary of text the owner replaced meanwhile", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		await store.update({ link, source: "Old text." }, context);
		const summary = { id: "old", markdown: "Of the old text.", promptVersion: 1, createdAt: 1 as never };
		await store.update({ link, source: "My own text." }, context);
		assert.equal(await store.appendSummary({ link, summary, source: "Old text.", run: "run-1" }, context), false);
		assert.deepEqual((await store.read({ link }, context))?.summaries, []);
		assert.equal(await store.runDone({ link, run: "run-1" }, context), false);
		assert.equal(await store.appendSummary({ link, summary, source: "My own text." }, context), true);
	});

	it("gives each of two prompts saved at once a version of its own", async () => {
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		const settings = "settings-1" as InboxSettingsId;
		await store.startSettings({ settings, value: { model: null, prompt: "", promptVersion: 1 } }, context);
		await Promise.all([
			store.setPrompt({ settings, prompt: "Short." }, context),
			store.setPrompt({ settings, prompt: "Long." }, context),
		]);
		assert.equal((await store.readSettings({ settings }, context))?.value.promptVersion, 3);
	});

	it("a default prompt change gives a refetched link a new summary id", () => {
		const row = { url: "https://example.com/post", source: "An English post." } as LinkRow;
		const model = "provider/model";
		const implicit = pipelineSummaryId(row, { prompt: "", promptVersion: 1 }, model);
		const explicit = pipelineSummaryId(row, { prompt: DEFAULT_PROMPT, promptVersion: 1 }, model);
		assert.equal(implicit, explicit);
		assert.notEqual(implicit, pipelineSummaryId(row, { prompt: "A custom prompt.", promptVersion: 2 }, model));
	});

	it("a retried pipeline run does not write its summary twice", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		const summary = { id: "key-1", markdown: "A summary.", promptVersion: 1, createdAt: 1 as never };
		await store.appendSummary({ link, summary, key: "key-1" }, context);
		await store.appendSummary({ link, summary, key: "key-1" }, context);
		assert.equal((await store.read({ link }, context))?.summaries.length, 1);
	});

	it("a successful summary clears an earlier summary failure", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		const current = await store.read({ link }, context);
		assert.ok(current);
		await store.update({ link, fetch: { ...current.fetch, error: "The summary failed." } }, context);
		const summary = { id: "fresh-summary", markdown: "A summary.", promptVersion: 1, createdAt: 1 as never };
		await store.appendSummary({ link, summary }, context);
		const next = await store.read({ link }, context);
		assert.equal(next?.fetch.error, undefined);
		assert.equal(next?.summaries.length, 1);
	});

	it("a pipeline run's summary and run record commit together, so its replay stops", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		const summary = { id: "run-summary", markdown: "A summary.", promptVersion: 1, createdAt: 1 as never };
		assert.equal(await store.runDone({ link, run: "run-1" }, context), false);
		await store.appendSummary({ link, summary, key: "run-summary", run: "run-1" }, context);
		assert.equal(await store.runDone({ link, run: "run-1" }, context), true);
		// The pipeline's replay guard is this read: a finished run returns before fetching or summarizing.
		assert.equal(await store.runDone({ link, run: "run-1" }, context), true);
		assert.equal((await store.read({ link }, context))?.summaries.length, 1);
	});

	it("a run that ends after its link was deleted leaves nothing behind", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		await store.clear({ link }, context);
		await store.finishRun({ link, run: "run-1" }, context);
		assert.equal(await store.runDone({ link, run: "run-1" }, context), false);
	});

	it("fails the questions a restart left waiting, and no others", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		const turn = (id: string, status: "answering" | "answered", askedAt: number) =>
			store.appendTurn({ link, turn: { id, question: "Why?", status, askedAt: askedAt as never } }, context);
		await turn("answered", "answered", 1);
		await turn("cut off", "answering", 1);
		await turn("new", "answering", 20);
		await store.failStaleTurns({ before: 10 as never, error: "Pi restarted." }, context);
		const stands = async () =>
			(await store.read({ link }, context))?.thread.map(({ status, error }) => [status, error]);
		assert.deepEqual(await stands(), [
			["answered", undefined],
			["failed", "Pi restarted."],
			["answering", undefined],
		]);
		await store.updateTurn({ link, turn: "cut off", status: "answered", answer: "Because." }, context);
		assert.deepEqual((await stands())?.[1], ["answered", undefined]);
	});

	it("says so when a link is asked for again while it is still being fetched", async () => {
		const ann = await k.person("Ann");
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		await k.holding(ann, k.pi, link, async (ref, ctx) => {
			await until(ref.link!, (row) => row.fetch.status === "failed", within("the first fetch", ctx));
			// The row says "failed" just before that run ends: ask until a new one starts.
			const ask = () => Promise.allSettled([ref.fetch!({}, ctx), ref.fetch!({ fullThread: 1 }, ctx)]);
			let both = await ask();
			while (both.every(({ status }) => status === "rejected")) both = await ask();
			assert.deepEqual(both.map(({ status }) => status).sort(), ["fulfilled", "rejected"]);
			assert.match(String(both.find((each) => each.status === "rejected")?.reason), /still being fetched/);
		});
	});

	it("deleting the thing clears its row and runs, and clearing again is harmless", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../plugin/store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		await store.finishRun({ link, run: "run-1" }, context);
		await store.clear({ link }, context);
		await store.clear({ link }, context);
		assert.equal(await store.runDone({ link, run: "run-1" }, context), false);
		assert.deepEqual((await store.links.one.page({ link }, 1, context)).items, []);
	});
});
