// Native recovery through the real nibble binary, Pi server and a session worker.
import assert from "node:assert/strict";
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { owner, TEST_MODEL_PROVIDER, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { NibbleCatalog, SessionImporter } from "../plugin/recovery-contract.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const UNREAD_SOURCE = fileURLToPath(new URL("../../pi-roam/chat-unread/plugin/", import.meta.url));
const NIBBLE = process.env.NIBBLE_BIN ?? fileURLToPath(new URL("../../target/debug/nibble", import.meta.url));
const realHome = process.env.HOME;
const realBinary = process.env.NIBBLE_BIN;
let home: string;
let server: TestServer | undefined;

beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), "nibble-native-recovery-"));
	process.env.HOME = home;
	process.env.NIBBLE_BIN = NIBBLE;
	const unread = join(home, "unread");
	cpSync(UNREAD_SOURCE, unread, { recursive: true });
	server = await testServer({ plugins: [ROOT, unread, TEST_MODEL_PROVIDER] }, context);
});

afterEach(async () => {
	await server?.close(context);
	server = undefined;
	process.env.HOME = realHome;
	if (realBinary === undefined) delete process.env.NIBBLE_BIN;
	else process.env.NIBBLE_BIN = realBinary;
	rmSync(home, { recursive: true, force: true });
});

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const user = (id: string, parentId: string | null, text: string) => ({
	type: "message",
	id,
	parentId,
	timestamp: "2026-01-01T00:00:00Z",
	message: { role: "user", content: text, timestamp: 1 },
});
const assistant = {
	role: "assistant",
	content: [{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } }],
	api: "anthropic-messages",
	provider: "anthropic",
	model: "claude-test",
	usage: {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "toolUse",
	timestamp: 2,
};

function piSession(sessionId: string, cwd: string): string {
	const folder = join(home, ".pi", "agent", "sessions", "--repo--");
	mkdirSync(folder, { recursive: true });
	const path = join(folder, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
	writeFileSync(
		path,
		line({ type: "session", version: 3, id: sessionId, timestamp: "2026-01-01T00:00:00Z", cwd }) +
			line(user("a", null, "read it")) +
			line({ type: "message", id: "b", parentId: "a", timestamp: "2026-01-01T00:00:01Z", message: assistant }) +
			line({
				type: "message",
				id: "c",
				parentId: "b",
				timestamp: "2026-01-01T00:00:02Z",
				message: {
					role: "toolResult",
					toolCallId: "call-1",
					toolName: "read",
					content: [{ type: "text", text: "readme" }],
					isError: false,
					timestamp: 3,
				},
			}) +
			line({
				type: "message",
				id: "abandoned",
				parentId: "a",
				timestamp: "2026-01-01T00:00:03Z",
				message: { ...assistant, content: [{ type: "text", text: "abandoned retry" }] },
			}) +
			line({
				type: "compaction",
				id: "e",
				parentId: "c",
				timestamp: "2026-01-01T00:00:04Z",
				summary: "Read the README",
				firstKeptEntryId: "b",
			}) +
			line({
				type: "context_edit",
				id: "f",
				parentId: "e",
				timestamp: "2026-01-01T00:00:05Z",
				targetId: "a",
				replacement: null,
			}) +
			line(user("g", "f", "continue")),
	);
	return path;
}

it("returns an empty JSON search when no sessions exist", async () => {
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			assert.deepEqual(await catalog.search({ query: "", limit: 20 }, ctx), []);
		},
		context,
		{ principal },
	);
});

it("recovers a pi session as native Durable entries and preserves its source", async () => {
	const repo = join(home, "repo");
	mkdirSync(repo);
	const sessionId = "11111111-1111-4111-8111-111111111111";
	const source = piSession(sessionId, repo);
	const before = readFileSync(source);
	let recoveredId: SessionId | undefined;
	let firstEntryId: number | undefined;
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			const found = await catalog.search({ query: "read", limit: 20 }, ctx);
			assert.ok(found.some((session) => session.sessionId === sessionId));
			const preview = await catalog.preview({ sessionId }, ctx);
			assert.ok(preview.messages.some((message) => message.text === "continue"));
			assert.ok(!preview.messages.some((message) => message.text === "abandoned retry"));
			const recovered = await catalog.recover({ sessionId }, ctx);
			recoveredId = sessionOf(recovered.session);
			assert.equal(recovered.entries, 5);
			const native = await ctx.get(AgentConversation, {
				session: sessionOf(recovered.session),
				conversation: ROOT_MAIN,
			});
			const page = await native.entries!({ order: "ascending", limit: 100 }, ctx);
			// AgentConversation deliberately exposes entries as unknown on the wire; they are Durable EntryRecords.
			const items = page.items as EntryRecord[];
			assert.deepEqual(
				items.map((entry) => entry.kind),
				["pi.user", "pi.assistant", "pi.tool-result", "pi.compaction", "pi.user"],
			);
			assert.equal(items[3]!.head, items[1]!.id);
			firstEntryId = items[0]!.id;
			// The page API strips context edits by design; the real copier below verifies the stored edit.
			assert.ok(!items.some((entry) => JSON.stringify(entry).includes("abandoned retry")));
			const importer = await ctx.get(SessionImporter, { session: sessionOf(recovered.session) });
			await assert.rejects(
				importer.write!({ entries: [{ sourceId: "bad", kind: "pi.assistant", model: [{}] }] }, ctx),
				/valid assistant message/,
			);
			await assert.rejects(
				importer.write!(
					{
						entries: [
							{
								sourceId: "duplicate",
								kind: "pi.user",
								model: [{ role: "user", content: "duplicate", timestamp: 1 }],
							},
						],
					},
					ctx,
				),
				/requires an empty Pi Roam session/,
			);
		},
		context,
		{ principal },
	);
	assert.ok(recoveredId);
	const deniedSession = recoveredId;
	await assert.rejects(
		server!.host.root(
			async (ctx) => {
				const catalog = await ctx.get(NibbleCatalog, {});
				await catalog.search({ query: "", limit: 1 }, ctx);
			},
			context,
			{ principal: { kind: "worker", session: deniedSession } },
		),
		/owner/i,
	);
	assert.deepEqual(readFileSync(source), before);
	const copyDir = join(home, ".nibble", "sessions", "roam", recoveredId);
	let copied: { type?: string; targetId?: string; replacement?: unknown }[] = [];
	for (let attempt = 0; attempt < 100; attempt++) {
		const names = existsSync(copyDir)
			? readdirSync(copyDir, { withFileTypes: true }).filter(
					(entry) => entry.isFile() && entry.name.endsWith(".jsonl"),
				)
			: [];
		if (names.length === 1) {
			copied = readFileSync(join(copyDir, names[0]!.name), "utf8")
				.trimEnd()
				.split("\n")
				.map((record) => JSON.parse(record));
			if (copied.some((record) => record.type === "context_edit")) break;
		}
		await delay(50);
	}
	const edit = copied.find((record) => record.type === "context_edit");
	assert.ok(edit, "the recovered Durable edit reaches nibble's copy");
	assert.equal(edit.targetId, `${recoveredId}:${firstEntryId}`);
	assert.equal(edit.replacement, null);
});

it("names the chat that has a session already, until that chat is deleted", async () => {
	const repo = join(home, "repo");
	mkdirSync(repo);
	const sessionId = "44444444-4444-4444-8444-444444444444";
	piSession(sessionId, repo);
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			const chat = async () =>
				(await catalog.search({ query: "", limit: 20 }, ctx)).find((one) => one.sessionId === sessionId)?.chat;
			assert.equal(await chat(), null);
			// Two tabs that both listed it without a chat.
			const [{ session }, other] = await Promise.all([
				catalog.recover({ sessionId }, ctx),
				catalog.recover({ sessionId }, ctx),
			]);
			assert.equal(other.session, session, "it is recovered once");
			assert.equal(await chat(), session);
			const pi = await server!.host.root(async (own) => (await own.get(Things, {})).pi({}, own), context);
			await (await ctx.get(Workspace, { workspace: pi })).removeWorkspace!({ workspace: session }, ctx);
			assert.equal(await chat(), null);
		},
		context,
		{ principal },
	);
});

it("finds what a deleted Pi Roam chat was recovered into", async () => {
	const sessionId = "01a2c75f-ef89-7557-aedc-d9551e0f1042";
	const folder = join(home, ".nibble", "sessions", "roam", sessionId);
	mkdirSync(folder, { recursive: true });
	cpSync(piSession(sessionId, home), join(folder, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`));
	rmSync(join(home, ".pi"), { recursive: true });
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			const found = async () =>
				(await catalog.search({ query: "", limit: 20 }, ctx)).find((one) => one.sessionId === sessionId);
			assert.equal((await found())?.agent, "roam");
			assert.equal((await found())?.chat, null);
			const { session } = await catalog.recover({ sessionId }, ctx);
			assert.equal((await found())?.chat, session);
		},
		context,
		{ principal },
	);
});

it("imports a self-edit at the end of a transcript", async () => {
	const repo = join(home, "repo");
	mkdirSync(repo);
	const sessionId = "33333333-3333-4333-8333-333333333333";
	const source = piSession(sessionId, repo);
	appendFileSync(source, line({ type: "context_edit", id: "h", parentId: "g", targetId: "g", replacement: null }));
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			const recovered = await catalog.recover({ sessionId }, ctx);
			assert.equal(recovered.entries, 6);
			const native = await ctx.get(AgentConversation, {
				session: sessionOf(recovered.session),
				conversation: ROOT_MAIN,
			});
			const page = await native.entries!({ order: "ascending", limit: 100 }, ctx);
			const items = page.items as EntryRecord[];
			assert.equal(items.at(-1)!.kind, "nibble.sessions.context");
		},
		context,
		{ principal },
	);
});

it("refuses recovery before creating a session when the host checkout is gone", async () => {
	const sessionId = "22222222-2222-4222-8222-222222222222";
	piSession(sessionId, join(home, "deleted-checkout"));
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const catalog = await ctx.get(NibbleCatalog, {});
			await assert.rejects(catalog.recover({ sessionId }, ctx), /restore the original checkout/);
		},
		context,
		{ principal },
	);
});
