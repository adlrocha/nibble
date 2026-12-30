// A real Pi Roam server and session worker with a scripted model: what lands in nibble's sessions folder, and what
// the real nibble binary lists, reads and indexes from it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const NIBBLE = process.env.NIBBLE_BIN ?? fileURLToPath(new URL("../../target/debug/nibble", import.meta.url));
const UNREAD_SOURCE = fileURLToPath(new URL("../../pi-roam/chat-unread/plugin/", import.meta.url));
const realHome = process.env.HOME;

let home: string;
let t: TestServer | undefined;
let h: TestHarness | undefined;
beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), "nibble-roam-"));
	process.env.HOME = home;
	const unread = join(home, "unread");
	cpSync(UNREAD_SOURCE, unread, { recursive: true });
	t = await testServer({ plugins: [ROOT, unread, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		h = undefined;
		t = undefined;
		process.env.HOME = realHome;
		rmSync(home, { recursive: true, force: true });
	}
});

type Line = {
	type: string;
	id: string;
	parentId?: string | null;
	message?: { role: string; content: { type: string; text?: string }[] };
};

function file(): string {
	const root = join(home, ".nibble", "sessions", "roam");
	const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".jsonl"));
	assert.equal(files.length, 1, files.join(", "));
	return join(root, files[0]!);
}

const lines = (): Line[] =>
	readFileSync(file(), "utf8")
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line));

const said = (): string[] =>
	lines()
		.filter((line) => line.type === "message")
		.map((line) => `${line.message!.role}: ${line.message!.content.map((part) => part.text ?? "").join("")}`);

/** Waits until the copy, which follows the conversation, holds `expected`. */
async function holds(expected: string[]): Promise<void> {
	let last: unknown;
	for (let tries = 0; tries < 100; tries++) {
		try {
			assert.deepEqual(said(), expected);
			return;
		} catch (error) {
			last = error;
			await delay(50);
		}
	}
	throw last;
}

async function ask(question: string, answer: string): Promise<void> {
	h!.respond([fauxAssistantMessage([fauxText(answer)])]);
	assert.equal((await h!.ask(question, context)).status, "done");
}

/** Runs nibble against this test's home, never the machine's real sessions or search cache. */
function nibble(...args: string[]): string {
	const result = spawnSync(NIBBLE, args, {
		encoding: "utf8",
		timeout: 10_000,
		env: { ...process.env, HOME: home, XDG_CACHE_HOME: join(home, ".cache"), PAGER: "cat" },
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, `nibble ${args.join(" ")} failed:\n${result.stderr}`);
	return result.stdout;
}

it("round-trips a live conversation through nibble list, read and search", async () => {
	const question = "Where does the quixotic quokka keep its key?";
	const answer = "Under the zephyr-proof mat.";
	await ask(question, answer);
	await holds([`user: ${question}`, `assistant: ${answer}`]);
	const id = lines()[0]!.id;

	const listed = nibble("session", "list", "--agent", "roam");
	assert.ok(listed.includes(id.slice(0, 8)), listed);
	assert.ok(listed.includes("quixotic quokka"), listed);

	const read = nibble("session", "read", id);
	assert.ok(read.includes(question), read);
	assert.ok(read.includes(answer), read);

	const searched = nibble("session", "search", "zephyr");
	const hit = searched.split("\n").find((line) => line.includes(id.slice(0, 8)));
	assert.ok(hit?.startsWith("··B"), searched);
});

it("writes the conversation as a pi session named by the Pi Roam session", async () => {
	await ask("Where is the key?", "Under the mat.");
	await holds(["user: Where is the key?", "assistant: Under the mat."]);
	const [header, first, second] = lines();
	assert.equal(header!.type, "session");
	assert.ok(file().endsWith(`_${header!.id}.jsonl`));
	assert.equal(first!.parentId, null);
	assert.equal(second!.parentId, first!.id);
	// Pi Roam's own entry ids repeat in every session, and nibble's usage table keeps one row per id.
	for (const line of [first!, second!]) assert.ok(line.id.startsWith(`${header!.id}:`), line.id);
});

it("goes on in the same file after a restart, without repeating or losing a message", async () => {
	await ask("One?", "First.");
	await holds(["user: One?", "assistant: First."]);
	// What a crash in the middle of a write leaves behind.
	appendFileSync(file(), '{"type":"message","id":"99.0"}\n{"type":"message","id":"99');
	await h!.restart(context);
	await ask("Two?", "Second.");
	await holds(["user: One?", "assistant: First.", "user: Two?", "assistant: Second."]);
});

it("fills the gap when a backup restore puts an older copy back under an open session", async () => {
	await ask("One?", "First.");
	await holds(["user: One?", "assistant: First."]);
	const older = readFileSync(file(), "utf8");
	await ask("Two?", "Second.");
	await holds(["user: One?", "assistant: First.", "user: Two?", "assistant: Second."]);
	writeFileSync(file(), older);
	await ask("Three?", "Third.");
	await holds([
		...["user: One?", "assistant: First.", "user: Two?", "assistant: Second."],
		...["user: Three?", "assistant: Third."],
	]);
});

it("keeps copying after a failed write", async () => {
	const root = join(home, ".nibble");
	rmSync(root, { recursive: true, force: true });
	writeFileSync(root, "in the way");
	await ask("One?", "First.");
	await delay(200);
	rmSync(root);
	await ask("Two?", "Second.");
	await holds(["user: One?", "assistant: First.", "user: Two?", "assistant: Second."]);
});
