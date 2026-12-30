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

function fixture(rows: NativeSession[] = [session], beforeStart?: () => Promise<void>) {
	const calls: string[] = [];
	const pruned: string[][] = [];
	let roster = rows;
	let offline = false;
	let rosterFailures = 0;
	let rosterCalls = 0;
	let failRosterAt = 0;
	const cli = new ClaudeCli("unused", async (args) => {
		if (offline) throw new Error("offline");
		if (args[0] === "agents") {
			rosterCalls++;
			if (rosterCalls === failRosterAt) throw new Error("roster unavailable after mutation");
			if (rosterFailures > 0) {
				rosterFailures--;
				throw new Error("roster unavailable");
			}
		}
		if (args[0] === "--bg" && beforeStart !== undefined) await beforeStart();
		calls.push(args.join(" "));
		if (args[0] === "agents") return JSON.stringify(roster.map((row) => ({ ...row, kind: "background" })));
		if (args[0] === "stop") {
			roster = roster.map((row) => ({ ...row, state: "stopped" }));
		}
		return "";
	});
	const adopted: string[] = [];
	const manager = new ClaudeManager(cli, {
		prepare: async (id) => {
			adopted.push(id);
			return "thing" as ClaudeSessionId;
		},
		abandon: async () => {},
		archive: async () => {},
		prune: async (present) => {
			pruned.push([...present]);
		},
	});
	return {
		manager,
		calls,
		adopted,
		pruned,
		setOffline: (value: boolean) => {
			offline = value;
		},
		failRoster: (count: number) => {
			rosterFailures = count;
		},
		failRosterAt: (call: number) => {
			failRosterAt = call;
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

it("returns the prepared wrapper after a native start even when the first roster read fails", async () => {
	const { manager, calls, adopted, failRoster } = fixture();
	failRoster(1);
	const thing = await manager.start(
		{ sessionId: session.sessionId, cwd: session.cwd, prompt: "Start once", name: "Native" },
		context,
	);
	assert.equal(thing, "thing");
	assert.equal(calls.filter((call) => call.startsWith("--bg --session-id")).length, 1);
	await manager.poll(context);
	assert.ok(adopted.includes(session.sessionId));
});

it("does not prune a prepared wrapper when a poll lands before the native start", async () => {
	const other = "660e8400-e29b-41d4-a716-446655440000";
	let manager: ClaudeManager | undefined;
	const { manager: created, pruned } = fixture([session], async () => manager!.poll(context));
	manager = created;
	await manager.start({ sessionId: other, cwd: "/repo", prompt: "Start" }, context);
	assert.ok(pruned.length > 0);
	assert.ok(pruned.every((present) => present.includes(other)));
});

it("treats roster failure after a successful resume as reconciliation work, not a failed resume", async () => {
	const { manager, failRosterAt } = fixture([{ ...session, state: "stopped" }]);
	failRosterAt(2);
	await manager.resume(session.sessionId, "Continue", context);
});

it("does not adopt an old inactive native session into the active dashboard", async () => {
	const { manager, adopted, pruned } = fixture([{ ...session, state: "stopped", startedAt: 1 }]);
	await manager.poll(context);
	assert.deepEqual(adopted, []);
	assert.deepEqual(pruned.at(-1), []);
});

it("stops by the short native id and reconciles the resulting state", async () => {
	const { manager, calls, failRosterAt } = fixture();
	failRosterAt(2);
	await manager.stop(session.sessionId, context);
	assert.ok(calls.includes("stop short"));
});
