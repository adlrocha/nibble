// Pull requests on a real Pi Roam server, with a scripted vert and nibble: who gets in, what the list answers, and a
// review's drafts reaching one chat, once.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	idOf,
	type PiRoamPrincipal,
	type Reference,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { Pulls } from "../plugin/contract.ts";
import { PullsStore } from "../plugin/store.ts";
import { EXPLANATION, file, LINES, pull, Stubs, whole } from "./stubs.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const KEY = { repository: "acme/app", number: 7 };
const DRAFT = {
	...KEY,
	path: "src/a.ts",
	side: "new" as const,
	line: 2,
	endLine: 2,
	quote: ["const two = 2;"],
	headSha: "a".repeat(40),
	body: "Why two?",
};

let stubs: Stubs;
let t: TestServer;
let owner: PagePerson;
let pi: WorkspaceId;
beforeEach(async () => {
	stubs = new Stubs();
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	await testModelProvider(t, { workspace: pi, by: owner, name: "Model" }, context);
});
afterEach(async () => {
	try {
		await t?.close(context);
	} finally {
		stubs.close();
	}
});

type Use<T> = (pulls: Reference<typeof Pulls>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>;
const as = async <T>(who: PagePerson, use: Use<T>): Promise<T> =>
	(await t.client(who, context)).root(async (ctx) => use(await ctx.get(Pulls, {}), ctx), context);
const asOwner = <T>(use: Use<T>) => as(owner, use);

/** What the chat `session` was sent, once it holds `count` messages. */
const sentTo = async (session: WorkspaceId, count: number): Promise<string[]> =>
	(await t.client(owner, context)).root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const conversation = (await until(agent.main, (key) => key !== null, within("the conversation", ctx)))!;
		const read = withTicks(await ctx.get(AgentConversation, { session: session as never, conversation }), "read")!;
		const inputs = (view: unknown) =>
			((view as ConversationView | null)?.entries ?? []).filter(
				({ kind }) => kind.endsWith("input") || kind === "pi.user",
			);
		const view = await until(read.view, (now) => inputs(now).length >= count, within("the messages", ctx));
		return inputs(view).map((entry) => JSON.stringify(entry));
	}, context);

it("lets in the owner alone, an Admin of the whole Pi neither", async () => {
	const ann = await person(t, { name: "Ann", in: [pi], role: "admin" }, context);
	await assert.rejects(as(ann, (pulls, ctx) => pulls.repositories({ days: 30, fresh: false }, ctx)));
	assert.equal((await asOwner((pulls, ctx) => pulls.repositories({ days: 30, fresh: false }, ctx))).length, 1);
});

it("lists the repositories worked in and their pull requests, and refuses any other repository", async () => {
	stubs.answer("prs", { version: 1, total: 2, pulls: [pull(7), pull(3, { updated: 1 })] });
	await asOwner(async (pulls, ctx) => {
		const [only] = await pulls.repositories({ days: 7, fresh: false }, ctx);
		assert.deepEqual(only, { repository: "acme/app", folder: stubs.repository, pinned: false });
		const { pulls: list } = await pulls.list({ repository: "acme/app", fresh: false }, ctx);
		assert.deepEqual(
			list.map(({ number }) => number),
			[7, 3],
		);
		assert.equal(await pulls.count({}, ctx), 1, "one untouched for long isn't counted");
		await assert.rejects(pulls.list({ repository: "acme/other", fresh: false }, ctx), /No session worked in/);
	});
});

it("keeps an added repository whatever the sessions say, until it is taken out", async () => {
	stubs.answer("sessions", []);
	await asOwner(async (pulls, ctx) => {
		const list = () => pulls.repositories({ days: 30, fresh: false }, ctx);
		assert.deepEqual(await list(), []);
		await assert.rejects(pulls.pin({ folder: stubs.home }, ctx), /origin is on GitHub/);
		await pulls.pin({ folder: stubs.repository }, ctx);
		assert.deepEqual(await list(), [{ repository: "acme/app", folder: stubs.repository, pinned: true }]);
		await pulls.unpin({ repository: "Acme/App" }, ctx);
		assert.deepEqual(await list(), []);
	});
});

it("says in vert's words why it can't answer", async () => {
	stubs.fail("error: unexpected argument '--json' found");
	await asOwner((pulls, ctx) =>
		assert.rejects(pulls.list({ repository: "acme/app", fresh: false }, ctx), /run nibble's installer again/),
	);
});

it("gives a file's lines for the commit shown, and refuses them once it moved on", async () => {
	await asOwner(async (pulls, ctx) => {
		const { pull: shown, files } = await pulls.detail({ ...KEY, fresh: false }, ctx);
		const ask = { ...KEY, headSha: shown.headSha, path: files[0]!.path };
		assert.equal((await pulls.file(ask, ctx))[0]?.lines.length, LINES.length);
		stubs.answer("pr", whole(7, [file("src/a.ts")], { head_sha: "b".repeat(40) }));
		await pulls.detail({ ...KEY, fresh: true }, ctx);
		await assert.rejects(pulls.file(ask, ctx), /new commits/);
	});
});

it("keeps drafts and viewed marks across a restart", async () => {
	await asOwner(async (pulls, ctx) => {
		const { files } = await pulls.detail({ ...KEY, fresh: false }, ctx);
		await pulls.setViewed({ ...KEY, path: "src/a.ts", digest: files[0]!.digest, viewed: true }, ctx);
		const { comments } = await pulls.comment(DRAFT, ctx);
		await pulls.edit({ ...KEY, id: comments[0]!.id, body: "Why two, and not three?" }, ctx);
	});
	t = await t.restart(context);
	const { comments, viewed } = await asOwner((pulls, ctx) => pulls.review(KEY, ctx));
	assert.deepEqual(
		comments.map(({ body, sentAt }) => ({ body, sentAt })),
		[{ body: "Why two, and not three?", sentAt: null }],
	);
	assert.equal(viewed.length, 1);
});

it("sends the drafts once to one chat, and later ones to the same chat", async () => {
	const session = await asOwner(async (pulls, ctx) => {
		await pulls.comment(DRAFT, ctx);
		const both = await Promise.all([pulls.send(KEY, ctx), pulls.send(KEY, ctx)]);
		assert.notEqual(both[0].session, null);
		assert.equal(both[1].session, both[0].session);
		assert.ok(both[1].comments.every(({ sentAt }) => sentAt !== null));
		await pulls.comment({ ...DRAFT, body: "And three?" }, ctx);
		assert.equal((await pulls.send(KEY, ctx)).session, both[0].session);
		return both[0].session!;
	});
	const messages = await sentTo(session, 2);
	assert.equal(messages.length, 2);
	assert.match(messages[0]!, /Why two\?/);
	assert.match(messages[1]!, /And three\?/);
	assert.doesNotMatch(messages[1]!, /Why two\?/);
});

it("keeps the commit comments were first sent at when the same send is tried again", async () => {
	await t.host.root(async (ctx) => {
		const store = await ctx.get(PullsStore, {});
		const pull = "acme/app#7";
		assert.equal(await store.sending({ pull, request: "one", headSha: "a" }, ctx), "a");
		assert.equal(await store.sending({ pull, request: "one", headSha: "b" }, ctx), "a");
		await store.sent({ pull, comments: [], at: 1 as EpochMs, headSha: "a" }, ctx);
		assert.equal((await store.review({ pull }, ctx)).sentTo, "a");
		assert.equal(await store.sending({ pull, request: "two", headSha: "b" }, ctx), "b");
	}, context);
});

it("starts another chat once the last one is archived", async () => {
	const things = await thingsStore(t.host, context);
	await asOwner(async (pulls, ctx) => {
		await pulls.comment(DRAFT, ctx);
		const { session } = await pulls.send(KEY, ctx);
		await things.setArchived({ parent: pi, workspace: session!, archived: true }, context);
		assert.equal((await pulls.review(KEY, ctx)).session, null);
		await pulls.comment({ ...DRAFT, body: "And three?" }, ctx);
		const again = await pulls.send(KEY, ctx);
		assert.notEqual(again.session, null);
		assert.notEqual(again.session, session);
	});
});

it("makes an explanation in the background, keeps it, and says why one failed", async () => {
	stubs.answer("explain", { ...whole(7, []), explanation: EXPLANATION });
	const ended = (pulls: Reference<typeof Pulls>, ctx: Ctx<PiRoamPrincipal>) =>
		(async () => {
			for (;;) {
				const now = await pulls.explanation(KEY, ctx);
				if (!now.running) return now;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
		})();
	await asOwner(async (pulls, ctx) => {
		assert.equal((await pulls.explain({ ...KEY, fresh: false }, ctx)).running, true);
		const made = await ended(pulls, ctx);
		assert.equal(made.error, null);
		assert.equal(made.explanation?.intent, "Corrects two.");
		stubs.fail("vert: the agent gave up");
		await pulls.explain({ ...KEY, fresh: true }, ctx);
		const failed = await ended(pulls, ctx);
		assert.equal(failed.error, "the agent gave up");
		assert.equal(failed.explanation?.intent, "Corrects two.", "the earlier one stays readable");
	});
});

/** The concern of the scripted explanation. */
const WHO = { id: "concern\n\nWho reads it?", headSha: "a".repeat(40) };

it("says how far the owner is with each pull request, and counts the ones that wait for the owner", async () => {
	const failing = { checks: "failing", open_checks: [{ name: "review", failed: true, url: null }] };
	stubs.answer("prs", { version: 1, total: 2, pulls: [pull(7, failing), pull(8, { draft: true })] });
	stubs.answer("explain", { ...whole(7, []), explanation: EXPLANATION });
	await asOwner(async (pulls, ctx) => {
		const board = async (fresh = false) => await pulls.list({ repository: "acme/app", fresh }, ctx);
		const mark = async () => (await board()).marks.find(({ number }) => number === 7)!;
		assert.equal(await pulls.count({}, ctx), 0);
		await pulls.ignore({ ...KEY, check: "review", ignored: true }, ctx);
		assert.deepEqual((await board()).ignored, ["review"]);
		assert.equal(await pulls.count({}, ctx), 1);

		await pulls.explain({ ...KEY, fresh: false }, ctx);
		while ((await mark()).explaining) await new Promise((resolve) => setTimeout(resolve, 20));
		const points = (await mark()).openPoints!;
		assert.ok(points > 1);
		await pulls.settle({ ...KEY, point: WHO, settled: true }, ctx);
		assert.equal((await mark()).openPoints, points - 1);
		await pulls.settle({ ...KEY, point: WHO, settled: false }, ctx);
		assert.equal((await mark()).openPoints, points);

		const asked = await pulls.comment({ ...DRAFT, path: "", quote: [], point: WHO }, ctx);
		assert.deepEqual(asked.settled, [{ ...WHO, state: "asked" }]);
		assert.equal((await mark()).drafts, 1);
		const removed = await pulls.remove({ ...KEY, id: asked.comments[0]!.id }, ctx);
		assert.deepEqual(removed.settled, [], "nobody was asked after all");
		await pulls.comment({ ...DRAFT, path: "", quote: [], point: WHO }, ctx);
		await pulls.send(KEY, ctx);
		assert.equal((await mark()).sentTo, "a".repeat(40));
		assert.equal(await pulls.count({}, ctx), 0, "it is the agent's turn");
		stubs.answer("prs", { version: 1, total: 1, pulls: [pull(7, { ...failing, head_sha: "b".repeat(40) })] });
		await board(true);
		assert.equal(await pulls.count({}, ctx), 1, "new commits came");
		assert.equal((await mark()).openPoints, null, "the explanation is of an earlier commit");
	});
});

it("merges the commit the owner saw, and says why GitHub refused", async () => {
	const merged = whole(7, [file("src/a.ts")]);
	stubs.answer("merged", { ...merged, pull: { ...merged.pull, state: "merged" } });
	const headSha = "a".repeat(40);
	await asOwner(async (pulls, ctx) => {
		await assert.rejects(pulls.merge({ repository: "acme/other", number: 7, headSha }, ctx), /No session worked in/);
		assert.deepEqual(stubs.ghRuns(), [], "only in a repository the owner works in");
		assert.equal((await pulls.merge({ ...KEY, headSha }, ctx)).state, "merged");
		assert.equal(stubs.ghRuns().at(-1), `pr merge 7 --repo acme/app --squash --match-head-commit ${headSha}`);
		stubs.fail("vert: timed out");
		await assert.rejects(pulls.merge({ ...KEY, headSha }, ctx), /GitHub took the merge.*timed out/);
		stubs.failGh("Head branch was modified. Review and try the merge again.");
		await assert.rejects(pulls.merge({ ...KEY, headSha }, ctx), /Head branch was modified/);
	});
	const ann = await person(t, { name: "Ann", in: [pi], role: "admin" }, context);
	const runs = stubs.ghRuns().length;
	await assert.rejects(as(ann, (pulls, ctx) => pulls.merge({ ...KEY, headSha }, ctx)));
	assert.equal(stubs.ghRuns().length, runs, "nobody but the owner");
});
