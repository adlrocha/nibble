// What the plugin keeps, across versions: a store an earlier version wrote still opens, with everything in it.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	type EpochMs,
	type Facet,
	type Host,
	method,
	nul,
	obj,
	openStore,
	type PiRoamPrincipal,
	Server,
	sqliteBackend,
	str,
} from "@earendil-works/pi-roam/v1";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import type { Comment } from "../plugin/contract.ts";
import { pullsPlugin } from "../plugin/plugin.ts";
import { Explanations, Ignored, Pins, Progress, PullsStore, Reviews, serveStore } from "../plugin/store.ts";
import { ExplanationsV1, ReviewsV1 } from "../plugin/store-v1.ts";

/** A host on the store file at `path` with `facet` loaded, for `work`; closed after it. */
async function on(path: string, facet: Facet<PiRoamPrincipal>, work: (host: Host<PiRoamPrincipal>) => Promise<void>) {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(error.kind),
	});
	try {
		await host.load([{ name: "pulls", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

/** The store as version 1 had it, which writes one pull request's rows. */
const OldStore = pullsPlugin.local("store", {
	version: 1,
	params: {},
	members: { put: method(obj({ pull: str() }), nul()) },
});

const PULL = "acme/app#7";
const SENT: Comment = {
	path: "src/a.ts",
	side: "new",
	line: 2,
	endLine: 2,
	quote: ["const two = 2;"],
	headSha: "a".repeat(40),
	id: "one",
	body: "Why two?",
	at: 1 as EpochMs,
	sentAt: 2 as EpochMs,
};
const EXPLAINED = {
	agent: "pi",
	headSha: "a".repeat(40),
	intent: "Corrects two.",
	steps: [],
	behaviors: [],
	concerns: [{ text: "Who reads it?", refs: [] }],
	rules: [],
	impact: null,
	unexplained: [],
};

it("opens what version 1 stored, and adds to it what version 1 couldn't hold", async () => {
	const folder = await mkdtemp(join(tmpdir(), "pulls-store-"));
	const path = join(folder, "store.sqlite");
	try {
		const old = defineFacet((host) => {
			host.serve(OldStore, (_params, self) => {
				const reviews = self.table(ReviewsV1);
				const explanations = self.table(ExplanationsV1);
				return {
					put: ({ pull }, ctx) =>
						self.tx(async (tx) => {
							tx.put(reviews, { pull, comments: [SENT], viewed: [{ path: "src/a.ts", digest: "d" }] });
							tx.put(explanations, { pull, explanation: EXPLAINED });
							return null;
						}, ctx),
				};
			});
		});
		await on(path, old, async (host) => {
			await (await host.get(OldStore, {}, context)).put({ pull: PULL }, context);
		});
		await on(path, defineFacet(serveStore), async (host) => {
			const store = await host.get(PullsStore, {}, context);
			const before = await store.review({ pull: PULL }, context);
			assert.deepEqual(before.comments, [SENT]);
			assert.deepEqual(before.viewed, [{ path: "src/a.ts", digest: "d" }]);
			assert.equal(before.sentTo, SENT.headSha, "what was sent counts as sent");
			assert.deepEqual(await store.explanation({ pull: PULL }, context), EXPLAINED);
			const whole: Comment = { ...SENT, id: "two", path: "", quote: [], sentAt: null };
			await store.add({ pull: PULL, comment: { ...whole, point: { id: "p", headSha: "a" } } }, context);
			const after = await store.review({ pull: PULL }, context);
			assert.deepEqual(
				after.comments.map(({ id }) => id),
				["one", "two"],
			);
			assert.equal(after.settled[0]?.state, "asked");
		});
	} finally {
		await rm(folder, { recursive: true });
	}
});

it("keeps every shape that shipped as it shipped", () => {
	// A store records these. One that differs needs a new version of its table, not a new line here.
	const shapes = [ReviewsV1, Reviews, ExplanationsV1, Explanations, Progress, Ignored, Pins].map(
		({ name, version, fingerprint }) => `${name} ${version} ${fingerprint}`,
	);
	assert.deepEqual(shapes, [
		"nibble.pulls.reviews 1 2fd8be85d8285362",
		"nibble.pulls.reviews 2 8a532d010415c13e",
		"nibble.pulls.explanations 1 3f967c6affb8ab85",
		"nibble.pulls.explanations 2 933ab98e4ecbca39",
		"nibble.pulls.progress 1 ff53c5d46909e747",
		"nibble.pulls.ignored-checks 1 50beb26c830198e7",
		"nibble.pulls.pins 1 c390eb206f1f1555",
	]);
});
