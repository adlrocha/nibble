// A real Pi server with a fake official CLI executable: discovery, transcript reads and lifecycle calls never touch
// the developer's actual Claude sessions.
import assert from "node:assert/strict";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, obj, str } from "@earendil-works/pi-roam/v1";
import { makeThing, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { owner, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { ClaudeController, ClaudeSessionKind } from "../plugin/claude-contract.ts";
import { ClaudeStore } from "../plugin/claude-store.ts";
import { nibblePlugin } from "../plugin/plugin.ts";

const ROOT = process.env.NIBBLE_ROAM_TEST_ROOT ?? fileURLToPath(new URL("../plugin/", import.meta.url));
const UNREAD_SOURCE = fileURLToPath(new URL("../../pi-roam/chat-unread/plugin/", import.meta.url));
const SESSION = "550e8400-e29b-41d4-a716-446655440000";
const LegacyKind = nibblePlugin.thing("claude-session", {
	version: 1,
	input: obj({ sessionId: str() }),
	state: {},
	ticks: {},
});
const LegacyFacet = defineFacet((host) => {
	thingServer(host, LegacyKind, { implement: () => ({}) });
});
const realHome = process.env.HOME;
const realBinary = process.env.NIBBLE_CLAUDE_BIN;
let home: string;
let server: TestServer | undefined;

beforeEach(async () => {
	home = mkdtempSync(join(tmpdir(), "nibble-claude-roam-"));
	process.env.HOME = home;
	const roster = join(home, "roster.json");
	const log = join(home, "calls.jsonl");
	writeFileSync(
		roster,
		JSON.stringify([
			{
				kind: "background",
				id: "short",
				sessionId: SESSION,
				cwd: home,
				name: "Existing",
				state: "working",
				startedAt: 1,
			},
		]),
	);
	writeFileSync(log, "");
	const binary = join(home, "claude-fake");
	writeFileSync(
		binary,
		`#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const rosterPath = process.env.FAKE_ROSTER;
const rows = () => JSON.parse(fs.readFileSync(rosterPath, "utf8"));
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n");
if (args[0] === "agents") {
  process.stdout.write(JSON.stringify(rows()));
} else if (args[0] === "--bg") {
  const sessionIndex = args.indexOf("--session-id");
  const resumeIndex = args.indexOf("--resume");
  const id = sessionIndex >= 0 ? args[sessionIndex + 1] : args[resumeIndex + 1];
  const all = rows();
  const found = all.find((row) => row.sessionId === id);
  if (found) { found.state = "working"; } else {
    all.push({ kind: "background", id: "new-short", sessionId: id, cwd: process.cwd(), name: args[args.indexOf("--name") + 1], state: "working", startedAt: 2 });
  }
  fs.writeFileSync(rosterPath, JSON.stringify(all));
} else if (args[0] === "stop") {
  const all = rows();
  const found = all.find((row) => row.id === args[1]);
  if (found) found.state = "stopped";
  fs.writeFileSync(rosterPath, JSON.stringify(all));
}
`,
	);
	chmodSync(binary, 0o755);
	process.env.NIBBLE_CLAUDE_BIN = binary;
	process.env.FAKE_ROSTER = roster;
	process.env.FAKE_LOG = log;
	const unread = join(home, "unread");
	cpSync(UNREAD_SOURCE, unread, { recursive: true });
	mkdirSync(join(home, ".claude", "projects", "project"), { recursive: true });
	writeFileSync(
		join(home, ".claude", "projects", "project", `${SESSION}.jsonl`),
		`${JSON.stringify({ type: "user", uuid: "one", parentUuid: null, message: { content: "Hello from Claude" } })}\n`,
	);
	server = await testServer(
		{ plugins: [ROOT, unread], facets: [{ name: "legacy-claude", facet: LegacyFacet }] },
		context,
	);
});

afterEach(async () => {
	await server?.close(context);
	server = undefined;
	process.env.HOME = realHome;
	if (realBinary === undefined) delete process.env.NIBBLE_CLAUDE_BIN;
	else process.env.NIBBLE_CLAUDE_BIN = realBinary;
	rmSync(home, { recursive: true, force: true });
});

it("adopts a native session, reads its transcript, and starts and stops through the official CLI", async () => {
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const _controller = await ctx.get(ClaudeController, {});
			const store = await ctx.get(ClaudeStore, {});
			let stored = await store.find({ sessionId: SESSION }, ctx);
			for (let attempt = 0; stored === null && attempt < 100; attempt++) {
				await delay(50);
				stored = await store.find({ sessionId: SESSION }, ctx);
			}
			assert.ok(stored);
			assert.ok(stored.thing, JSON.stringify(stored));
			const things = await ctx.get(Things, {});
			const workspace = await things.pi({}, ctx);
			const ref = await ctx.get(ClaudeSessionKind.contract, { workspace, thing: stored.thing });
			assert.equal(ref.record!.value.state, "working");
			const transcript = await ref.transcript!({}, ctx);
			assert.deepEqual(
				transcript.messages.map(({ text }) => text),
				["Hello from Claude"],
			);

			const made = await _controller.start({ folder: home, prompt: "Fix ✨", name: "From Pi" }, ctx);
			assert.ok(made);
			const updated = await ctx.get(ClaudeSessionKind.contract, { workspace, thing: stored.thing });
			await updated.stop!(ctx);
		},
		context,
		{ principal },
	);
	const calls = readFileSync(process.env.FAKE_LOG!, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	assert.ok(calls.some((args) => args[0] === "--bg" && args.includes("--session-id") && args.at(-1) === "Fix ✨"));
	assert.ok(calls.some((args) => args[0] === "stop" && args[1] === "short"));
});

it("preserves a legacy fixed entry while adopting the new keyed entry", async () => {
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			const workspace = await things.pi({}, ctx);
			const { thing: legacy } = await makeThing(
				things,
				LegacyKind,
				{
					workspace,
					name: "Legacy fixed entry",
					input: { sessionId: SESSION },
					by: { kind: "plugin", plugin: nibblePlugin.name },
					fixed: true,
				},
				ctx,
			);
			const _controller = await ctx.get(ClaudeController, {});
			const store = await ctx.get(ClaudeStore, {});
			let current = await store.find({ sessionId: SESSION }, ctx);
			for (let attempt = 0; current === null && attempt < 100; attempt++) {
				await delay(50);
				current = await store.find({ sessionId: SESSION }, ctx);
			}
			assert.ok(current);
			assert.notEqual(current.thing, legacy);
			assert.ok((await things.factsOf({ rows: [legacy] }, ctx))[0]);
		},
		context,
		{ principal },
	);
});

it("archives and restores only the Pi wrapper without stopping or deleting the native session", async () => {
	const principal = await owner(server!, context);
	await server!.host.root(
		async (ctx) => {
			const _controller = await ctx.get(ClaudeController, {});
			const store = await ctx.get(ClaudeStore, {});
			let stored = await store.find({ sessionId: SESSION }, ctx);
			for (let attempt = 0; stored === null && attempt < 100; attempt++) {
				await delay(50);
				stored = await store.find({ sessionId: SESSION }, ctx);
			}
			assert.ok(stored);
			const things = await ctx.get(Things, {});
			await things.remove({ thing: stored.thing }, ctx);
			let deleted = await store.find({ sessionId: SESSION }, ctx);
			for (let attempt = 0; deleted !== null && attempt < 100; attempt++) {
				await delay(50);
				deleted = await store.find({ sessionId: SESSION }, ctx);
			}
			assert.equal(deleted, null);
			assert.equal((await store.archived.all.page({}, 10, ctx)).items.length, 1);
			const restored = await _controller.restore({ sessionId: SESSION }, ctx);
			assert.ok(restored);
			assert.ok(await store.find({ sessionId: SESSION }, ctx));
			assert.equal((await store.archived.all.page({}, 10, ctx)).items.length, 0);
		},
		context,
		{ principal },
	);
	const calls = readFileSync(process.env.FAKE_LOG!, "utf8");
	assert.ok(!calls.includes('"stop"'));
	assert.ok(!calls.includes('"rm"'));
});

it("adopts the same native session after a Pi restart without stopping it", async () => {
	const principal = await owner(server!, context);
	const adopt = async () => {
		await server!.host.root(
			async (ctx) => {
				await ctx.get(ClaudeController, {});
				const store = await ctx.get(ClaudeStore, {});
				for (let attempt = 0; attempt < 100; attempt++) {
					const rows = await store.list({}, ctx);
					if (rows.length === 1 && rows[0]!.sessionId === SESSION) return;
					await delay(50);
				}
				assert.fail("native session was not adopted");
			},
			context,
			{ principal },
		);
	};
	await adopt();
	server = await server!.restart(context);
	await adopt();
	const calls = readFileSync(process.env.FAKE_LOG!, "utf8");
	assert.ok(!calls.includes('"stop"'));
});
