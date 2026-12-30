// The file alone, for what a scripted conversation can't easily bring about: compactions, resets, forks and damage.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { Transcript } from "../plugin/transcript.ts";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "nibble-transcript-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1_800_000_000_000 });
const entry = (id: number, text: string | undefined, more: object = {}): EntryRecord =>
	({
		id,
		conversationId: 1,
		kind: "test",
		...(text === undefined ? {} : { model: [user(text)] }),
		...more,
	}) as unknown as EntryRecord;

type Line = {
	replacement?: unknown;
	id: string;
	type: string;
	summary?: string;
	firstKeptEntryId?: string;
	targetId?: string;
};
const files = () => readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
const read = (name = files()[0]!): Line[] =>
	readFileSync(join(dir, name), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));
const ids = (name?: string) => read(name).map((line) => line.id);

it("records a compaction the way pi does, also one a later worker writes", async () => {
	await (await Transcript.open(dir, "s")).append([entry(2, "a"), entry(5, "b"), entry(7, "c")], "/w");
	// Entry 4 is one the file has no line for.
	await (await Transcript.open(dir, "s")).append(
		[entry(8, "Before this:\n\n<summary>\nsummary\n</summary>", { head: 4 })],
		"/w",
	);
	const { type, summary, firstKeptEntryId } = read().at(-1)!;
	assert.deepEqual(
		{ type, summary, firstKeptEntryId },
		{ type: "compaction", summary: "summary", firstKeptEntryId: "s:5" },
	);
});

it("records a reset as a compaction that keeps nothing", async () => {
	await (await Transcript.open(dir, "s")).append(
		[entry(2, "a"), entry(3, undefined, { head: 3 }), entry(4, "b")],
		"/w",
	);
	const reset = read()[2]!;
	assert.equal(reset.type, "compaction");
	assert.equal(reset.firstKeptEntryId, "s:3");
	assert.ok(reset.summary);
});

it("records what an edit takes out of the context", async () => {
	const edits = [{ target: 2, action: "omit" }];
	await (await Transcript.open(dir, "s")).append([entry(2, "a"), entry(3, "b", { edits })], "/w");
	assert.deepEqual(ids(), ["s", "s:2", "s:3.0", "s:3"]);
	assert.equal(read()[2]!.targetId, "s:2");
});

it("records what an edit replaces in the context", async () => {
	const edits = [{ target: 2, action: "replace", messages: [user("short")] }];
	await (await Transcript.open(dir, "s")).append([entry(2, "long"), entry(3, undefined, { edits })], "/w");
	assert.deepEqual(read()[2]!.replacement, { content: user("short").content });
});

it("keeps a session's conversations apart, each picked up where it stopped", async () => {
	await (await Transcript.open(dir, "s")).append([entry(1, "a")], "/w");
	await (await Transcript.open(dir, "s-4")).append([entry(6, "sub")], "/w");
	const sub = await Transcript.open(dir, "s-4");
	assert.equal(sub.through, 6);
	await sub.append([entry(7, "more")], "/w");
	assert.equal((await Transcript.open(dir, "s")).through, 1);
	assert.deepEqual(
		files()
			.map((name) => ids(name))
			.sort(),
		[
			["s", "s:1"],
			["s-4", "s-4:6", "s-4:7"],
		],
	);
});

it("drops a damaged end, even one that has a newline", async () => {
	await (await Transcript.open(dir, "s")).append([entry(1, "a"), entry(2, "b")], "/w");
	appendFileSync(join(dir, files()[0]!), '{"type":"message","id":"s:3.0"}\n{"type":"mess\n');
	const again = await Transcript.open(dir, "s");
	assert.equal(again.through, 2);
	await again.append([entry(3, "c")], "/w");
	assert.deepEqual(ids(), ["s", "s:1", "s:2", "s:3"]);
});

it("leaves no second file after a first write that failed", async () => {
	writeFileSync(join(dir, "2020-01-01T00-00-00-000Z_s.jsonl"), '{"type":"sess');
	await (await Transcript.open(dir, "s")).append([entry(1, "a")], "/w");
	assert.equal(files().length, 1);
	assert.deepEqual(ids(), ["s", "s:1"]);
});

it("looks again for a file while it has none, so a restored one is continued", async () => {
	const waiting = await Transcript.open(dir, "s");
	await (await Transcript.open(dir, "s")).append([entry(1, "a")], "/w");
	assert.equal(await waiting.unchanged(), false);
});

it("notices a restored file of the same size", async () => {
	const open = await Transcript.open(dir, "s");
	await open.append([entry(1, "a")], "/w");
	assert.equal(await open.unchanged(), true);
	const path = join(dir, files()[0]!);
	writeFileSync(path, readFileSync(path));
	utimesSync(path, 1_700_000_000, 1_700_000_000);
	assert.equal(await open.unchanged(), false);
});
