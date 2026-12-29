import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, type Ctx } from "@earendil-works/pi-roam/v1";
import type { ClaudeSessionId } from "../plugin/claude-contract.ts";

const context = BACKGROUND_CONTEXT as unknown as Ctx;

import { ClaudeCli, type NativeSession } from "../plugin/claude-cli.ts";
import { ClaudeManager } from "../plugin/claude-manager.ts";

const session: NativeSession = {
	id: "short",
	sessionId: "550e8400-e29b-41d4-a716-446655440000",
	cwd: "/repo",
	name: "Test",
	state: "working",
	startedAt: 1,
};

function fixture(rows: NativeSession[] = [session]) {
	const calls: string[] = [];
	let roster = rows;
	let offline = false;
	const cli = new ClaudeCli("unused", async (args) => {
		if (offline) throw new Error("offline");
		calls.push(args.join(" "));
		if (args[0] === "agents") return JSON.stringify(roster.map((row) => ({ ...row, kind: "background" })));
		if (args[0] === "stop") {
			roster = roster.map((row) => ({ ...row, state: "stopped" }));
		}
		return "";
	});
	const adopted: string[] = [];
	const manager = new ClaudeManager(cli, {
		adopt: async (row) => {
			adopted.push(row.sessionId);
		},
		prune: async () => {},
		thingFor: async (id) => (id === session.sessionId ? ("thing" as ClaudeSessionId) : undefined),
	});
	return {
		manager,
		calls,
		adopted,
		setOffline: (value: boolean) => {
			offline = value;
		},
	};
}

it("adopts each native session once per successful poll without duplication", async () => {
	const { manager, adopted } = fixture();
	await manager.poll(context);
	await manager.poll(context);
	assert.deepEqual(adopted, [session.sessionId, session.sessionId]);
	assert.equal(manager.records.get(session.sessionId)!.revision, 2);
});

it("keeps the last good records when discovery fails", async () => {
	const { manager, setOffline } = fixture();
	await manager.poll(context);
	setOffline(true);
	await assert.rejects(manager.poll(context), /offline/);
	assert.equal(manager.records.get(session.sessionId)!.state, "working");
});

it("refuses to resume an active session without invoking Claude", async () => {
	const { manager, calls } = fixture();
	await assert.rejects(manager.resume(session.sessionId, "duplicate", context), /active or unavailable/);
	assert.equal(calls.filter((call) => call.startsWith("--bg")).length, 0);
});

it("resumes a stopped session with its full UUID", async () => {
	const { manager, calls } = fixture([{ ...session, state: "stopped" }]);
	await manager.resume(session.sessionId, "Continue", context);
	assert.ok(calls.some((call) => call === `--bg --resume ${session.sessionId} -- Continue`));
});

it("stops by the short native id and reconciles the resulting state", async () => {
	const { manager, calls } = fixture();
	await manager.stop(session.sessionId, context);
	assert.ok(calls.includes("stop short"));
	assert.equal(manager.records.get(session.sessionId)!.state, "stopped");
});
