// What a pull request needs: where it stands in the list, its points, and merging it with gh.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Mark, POINT_ID_MAX, type Pull } from "../plugin/contract.ts";
import { ghFailure, merge } from "../plugin/github.ts";
import { explainedPoints, githubPoints, isQuiet, openPoints, stageOf } from "../plugin/needs.ts";
import { placeWords } from "../plugin/places.ts";
import { parseExplanation, parsePulls, VertError } from "../plugin/vert.ts";
import { EXPLANATION, pull, whole } from "./stubs.ts";

const HEAD = "a".repeat(40);
const pulled = (more: object = {}): Pull =>
	parsePulls(JSON.stringify({ version: 1, total: 1, pulls: [pull(7, more)] })).pulls[0]!;
const mark = (more: Partial<Mark> = {}): Mark => ({
	number: 7,
	drafts: 0,
	sentTo: null,
	explaining: false,
	explainFailed: false,
	openPoints: null,
	...more,
});
const check = (name: string, failed: boolean) => ({ name, failed, url: null });
const failing = (...names: string[]) => ({ checks: "failing", open_checks: names.map((name) => check(name, true)) });

describe("where a pull request stands", () => {
	it("is ready only when nothing on GitHub holds it", () => {
		assert.equal(stageOf(pulled(), undefined, []), "ready");
		assert.equal(stageOf(pulled({ checks: null }), undefined, []), "ready", "a repository without checks");
		for (const held of [
			{ draft: true },
			{ conflicts: true },
			{ conflicts: null },
			{ review: "changes_requested" },
			failing("test"),
			{ checks: "pending", open_checks: [check("test", false)] },
			{ checks: "failing", open_checks: null },
			{ checks: "pending", open_checks: null },
		])
			assert.equal(stageOf(pulled(held), undefined, []), "blocked", JSON.stringify(held));
		assert.equal(stageOf(pulled({ bot: true }), undefined, []), "bots");
	});

	it("leaves out the checks the owner doesn't count, and no others", () => {
		assert.equal(stageOf(pulled(failing("review")), undefined, ["review"]), "ready");
		assert.equal(stageOf(pulled(failing("review", "test")), undefined, ["review"]), "blocked");
		const unread = pulled({ checks: "failing", open_checks: null });
		assert.equal(stageOf(unread, undefined, ["review"]), "blocked", "checks nobody read may be others");
	});

	it("is with the agent after a send, and the owner's again once a push's checks ended", () => {
		const sent = mark({ sentTo: "b".repeat(40) });
		assert.equal(stageOf(pulled(), mark({ sentTo: HEAD }), []), "agent");
		assert.equal(stageOf(pulled(), sent, []), "again");
		assert.equal(stageOf(pulled(failing("test")), sent, []), "again");
		assert.equal(stageOf(pulled({ checks: "pending", open_checks: [check("test", false)] }), sent, []), "agent");
	});
});

it("folds what nobody touched for long, unless comments were sent on it", () => {
	const old = pulled({ updated: 1 });
	assert.equal(isQuiet(pulled(), undefined), false);
	assert.equal(isQuiet(old, mark()), true);
	assert.equal(isQuiet(old, mark({ sentTo: HEAD })), false);
});

describe("points", () => {
	const explained = (more: object = {}) =>
		explainedPoints(parseExplanation(JSON.stringify({ ...whole(7, []), explanation: { ...EXPLANATION, ...more } })));

	it("put the gravest first, and say who found each", () => {
		const points = explained({
			invariant_checks: [
				{ id: "a", rule: "Strained", status: "tension", detail: "", refs: [] },
				{ id: "b", rule: "Broken", status: "violated", detail: "", refs: [] },
			],
			unexplained: [{ path: "src/b.ts", hunk: 0, label: "@@ 1" }],
		});
		assert.deepEqual(
			points.map(({ kind, source }) => `${kind} ${source}`),
			["violated agent", "concern agent", "tension agent", "unexplained vert", "untested agent"],
		);
	});

	it("stay settled while they say the same, and come back when they don't", () => {
		const points = explained();
		const settled = points.map(({ id, headSha }) => ({ id, headSha, state: "fine" as const }));
		assert.deepEqual(openPoints(explained(), settled), []);
		const [other] = openPoints(explained({ concerns: [{ text: "Who else reads it?", refs: [] }] }), settled);
		assert.equal(other?.text, "Who else reads it?");
	});

	it("are open again when a later commit still has what the owner asked to fix", () => {
		const points = explained();
		const settled = points.map(({ id, headSha }) => ({ id, headSha, state: "asked" as const }));
		assert.deepEqual(openPoints(points, settled), []);
		const later = points.map((point) => ({ ...point, headSha: "b".repeat(40) }));
		assert.equal(openPoints(later, settled).length, points.length);
	});

	it("are told apart when only their ends differ, past the longest id", () => {
		const long = "x".repeat(600);
		const points = explained({ concerns: ["one", "two"].map((end) => ({ text: long + end, refs: [] })) });
		const ids = points.filter(({ kind }) => kind === "concern").map(({ id }) => id);
		assert.equal(new Set(ids).size, 2);
		assert.ok(ids.every((id) => id.length <= POINT_ID_MAX));
	});

	it("show a check again when it fails on a new commit", () => {
		const [first] = githubPoints(pulled(failing("test")), []);
		const [second] = githubPoints(pulled({ ...failing("test"), head_sha: "b".repeat(40) }), []);
		assert.equal(openPoints([second!], [{ id: first!.id, headSha: HEAD, state: "asked" }]).length, 1);
		assert.deepEqual(githubPoints(pulled(failing("test")), ["test"]), []);
	});
});

it("names the code of a point by its file and line", () => {
	const words = (label: string) => placeWords({ path: "src/a.ts", hunk: 0, label });
	assert.equal(words("@@ -342,8 +349,16 @@ pub struct Client {"), "src/a.ts:349 pub struct Client {");
	assert.equal(words("@@ -0,0 +1 @@"), "src/a.ts:1");
	assert.equal(words(""), "src/a.ts");
	assert.equal(words("src/a.ts:2"), "src/a.ts:2");
});

describe("vert's answer", () => {
	it("links only to web pages, whatever a check says", () => {
		const open_checks = [
			{ name: "a", failed: true, url: "javascript:alert(1)" },
			{ name: "b", failed: true, url: "https://ci.test/1" },
		];
		assert.deepEqual(
			pulled({ open_checks }).openChecks?.map(({ url }) => url),
			[null, "https://ci.test/1"],
		);
	});

	it("is refused from a vert that doesn't name the checks, rather than read as none", () => {
		assert.throws(() => pulled({ open_checks: undefined }), VertError);
	});

	it("is refused when a diagram's arrow leads nowhere", () => {
		const diagram = { title: "", nodes: [], edges: [{ from: 0, to: 1, label: "", change: "same" }] };
		const answer = { ...whole(7, []), explanation: { ...EXPLANATION, diagram } };
		assert.throws(() => parseExplanation(JSON.stringify(answer)), VertError);
	});
});

describe("merging", () => {
	const KEY = { repository: "acme/app", number: 7, headSha: HEAD };

	it("uses the repository's method, and names the commit the owner saw", async () => {
		for (const [method, flag] of [
			["MERGE", "--merge"],
			["SQUASH", "--squash"],
			["REBASE", "--rebase"],
		]) {
			const runs: string[] = [];
			await merge(KEY, async (args) => {
				runs.push(args.join(" "));
				return `${method}\n`;
			});
			assert.equal(runs.at(-1), `pr merge 7 --repo acme/app ${flag} --match-head-commit ${HEAD}`);
			assert.doesNotMatch(runs.join("\n"), /--admin|--auto|--delete-branch/);
		}
	});

	it("doesn't merge with a method it doesn't know", async () => {
		const runs: string[] = [];
		await assert.rejects(
			merge(KEY, async (args) => {
				runs.push(args[0]!);
				return "";
			}),
			/merge method/,
		);
		assert.deepEqual(runs, ["repo"]);
	});

	it("repeats gh's own words, and warns when a merge may have gone through", () => {
		assert.equal(ghFailure({ stderr: "Head branch was modified.\n" }).message, "Head branch was modified.");
		assert.match(ghFailure({ killed: true, stderr: "" }).message, /may have merged/);
		assert.match(ghFailure({ code: "ENOENT" }).message, /isn't installed/);
	});
});
