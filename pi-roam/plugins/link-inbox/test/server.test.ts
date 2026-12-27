// The link kind on the server: who gets what, the make's row and pipeline start, a failed fetch landing on the row
// (the link is kept, with the reason), source edits, archive, and the model-less failure paths a person can hit.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until, Workspace } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { LinkKind } from "../contract.ts";
import { linkInboxPlugin } from "../plugin.ts";
import server from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof LinkKind>;
beforeEach(async () => {
	k = await kindServer({ name: linkInboxPlugin.name, root: ROOT, server }, LinkKind, context);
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

	it("deleting the thing clears its row, and clearing again is harmless", async () => {
		const link = await k.thingIn(k.pi, "A link", { url: "https://nonexistent.invalid/a" });
		const { LinksStore } = await import("../store.ts");
		const store = await k.host.get(LinksStore, {}, context);
		await store.clear({ link }, context);
		await store.clear({ link }, context);
		assert.deepEqual((await store.links.one.page({ link }, 1, context)).items, []);
	});
});
