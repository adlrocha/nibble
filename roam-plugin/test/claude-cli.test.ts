import assert from "node:assert/strict";
import { it } from "node:test";
import { ClaudeCli, parseRoster } from "../plugin/claude-cli.ts";

it("lists only identifiable native background sessions and preserves unknown states", () => {
	const rows = parseRoster(
		JSON.stringify([
			{ kind: "interactive", cwd: "/one", startedAt: 1 },
			{
				kind: "background",
				id: "short",
				sessionId: "550e8400-e29b-41d4-a716-446655440000",
				cwd: "/two",
				name: "Dashboard",
				state: "future-state",
				startedAt: 2,
				status: "idle",
			},
			{ kind: "background", id: "starting", cwd: "/three", state: "working", startedAt: 3 },
		]),
	);
	assert.equal(rows.length, 1);
	assert.equal(rows[0]!.state, "future-state");
	assert.equal(rows[0]!.status, "idle");
});

it("rejects a malformed roster instead of interpreting it as no sessions", () => {
	assert.throws(() => parseRoster("{}"));
	assert.throws(() => parseRoster("not json"));
});

it("starts, resumes and stops with exact argument boundaries", async () => {
	const calls: { args: readonly string[]; cwd?: string }[] = [];
	const cli = new ClaudeCli("unused", async (args, cwd) => {
		calls.push({ args, cwd });
		return "[]";
	});
	const sessionId = "550e8400-e29b-41d4-a716-446655440000";
	await cli.start({ sessionId, cwd: "/tmp/a repo", name: " Héllo ", prompt: "--print\nFix ✨" });
	await cli.resume({ sessionId, cwd: "/tmp/a repo" }, "Continue with spaces");
	await cli.stop({ id: "short-id" });
	assert.deepEqual(calls, [
		{
			args: ["--bg", "--session-id", sessionId, "--name", "Héllo", "--", "--print\nFix ✨"],
			cwd: "/tmp/a repo",
		},
		{ args: ["--bg", "--resume", sessionId, "--", "Continue with spaces"], cwd: "/tmp/a repo" },
		{ args: ["stop", "short-id"], cwd: undefined },
	]);
	assert.ok(calls.every(({ args }) => !args.includes("--print") && !args.includes("-p")));
});

it("always asks for completed native sessions too", async () => {
	let args: readonly string[] = [];
	const cli = new ClaudeCli("unused", async (given) => {
		args = given;
		return "[]";
	});
	assert.deepEqual(await cli.list(), []);
	assert.deepEqual(args, ["agents", "--json", "--all"]);
});
