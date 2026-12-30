import assert from "node:assert/strict";
import { it } from "node:test";
import { NibbleCli, parseSearch } from "../plugin/recovery-cli.ts";

const record = {
	agent: "pi",
	session_id: "12345678-abcd",
	title: "Fix search",
	summary: "Search was fixed",
	workspace: "/repo",
	host_workspace: "/repo",
	path: "/tmp/session.jsonl",
	updated_at: "2026-01-01T00:00:00Z",
	size_bytes: 42,
	matches: { summary: true, title: false, body_count: 2 },
};

it("uses nibble's ranked JSON interface without a shell", async () => {
	const calls: { args: readonly string[]; maxBuffer: number; timeout: number }[] = [];
	const cli = new NibbleCli("nibble-test", async (args, maxBuffer, timeout) => {
		calls.push({ args, maxBuffer, timeout });
		return JSON.stringify([record]);
	});
	const sessions = await cli.search("fix   search", 50);
	assert.deepEqual(calls[0]?.args, ["session", "search", "--json", "--limit", "50", "--", "fix", "search"]);
	assert.equal(sessions[0]?.sessionId, record.session_id);
	assert.equal(sessions[0]?.path, record.path);
	assert.equal(sessions[0]?.matches?.bodyCount, 2);
});

it("passes hyphen-leading search text as data, never as CLI options", async () => {
	let args: readonly string[] = [];
	const cli = new NibbleCli("nibble-test", async (passed) => {
		args = passed;
		return "[]";
	});
	await cli.search("--help", 20);
	assert.deepEqual(args, ["session", "search", "--json", "--limit", "20", "--", "--help"]);
});

it("re-resolves recovery details by full session id", async () => {
	let args: readonly string[] = [];
	const cli = new NibbleCli("nibble-test", async (passed) => {
		args = passed;
		return JSON.stringify({ ...record, matches: undefined });
	});
	const info = await cli.info("12345678-abcd");
	assert.deepEqual(args, ["session", "info", "--json", "12345678-abcd"]);
	assert.equal(info.hostWorkspace, "/repo");
	assert.equal(info.matches, undefined);
});

it("rejects malformed process output at the trust boundary", () => {
	assert.throws(() => parseSearch("{}"), /did not return an array/);
	assert.throws(() => parseSearch(JSON.stringify([{ ...record, agent: "other" }])), /unsupported session agent/);
	assert.throws(() => parseSearch(JSON.stringify([{ ...record, size_bytes: -1 }])), /invalid session size/);
});
