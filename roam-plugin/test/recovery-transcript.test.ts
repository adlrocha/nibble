import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { gzipSync } from "node:zlib";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-roam/v1/worker";
import {
	importedEntriesError,
	parseTranscript,
	readTranscript,
	transcriptPreview,
} from "../plugin/recovery-transcript.ts";

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const user = (id: string, parentId: string | null, text: string) => ({
	type: "message",
	id,
	parentId,
	message: { role: "user", content: text, timestamp: 1 },
});
const assistant = (id: string, parentId: string, text: string, content?: AssistantMessage["content"]) => ({
	type: "message",
	id,
	parentId,
	message: {
		role: "assistant",
		content: content ?? [{ type: "text", text }],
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
		stopReason: "stop",
		timestamp: 2,
	},
});

it("imports only the newest active pi branch, not abandoned retries", () => {
	const parsed = parseTranscript(
		line({ type: "session", version: 3, id: "session" }) +
			line(user("a", null, "question")) +
			line(assistant("b", "a", "kept answer")) +
			line(assistant("c", "a", "abandoned retry")) +
			line(user("d", "b", "follow up")),
		"pi",
	);
	assert.deepEqual(
		parsed.entries.map((entry) => entry.sourceId),
		["a", "b", "d"],
	);
	assert.equal((parsed.entries[1]!.model![0] as AssistantMessage).content[0]!.type, "text");
	assert.equal(parsed.warnings.length, 0);
});

it("keeps compaction boundaries, tool pairs and a trailing context edit", () => {
	const call = assistant("b", "a", "", [
		{ type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md" } },
	]);
	const result = {
		type: "message",
		id: "c",
		parentId: "b",
		message: {
			role: "toolResult",
			toolCallId: "call-1",
			toolName: "read",
			content: [{ type: "text", text: "readme" }],
			isError: false,
			timestamp: 3,
		},
	};
	const parsed = parseTranscript(
		line(user("a", null, "read it")) +
			line(call) +
			line(result) +
			line({
				type: "compaction",
				id: "d",
				parentId: "c",
				summary: "We read the README",
				firstKeptEntryId: "b",
				timestamp: "2026-01-01T00:00:00Z",
			}) +
			line({ type: "context_edit", id: "e", parentId: "d", targetId: "a", replacement: null }) +
			line(user("f", "e", "continue")),
		"omp",
	);
	assert.deepEqual(
		parsed.entries.map((entry) => entry.kind),
		["pi.user", "pi.assistant", "pi.tool-result", "pi.compaction", "pi.user"],
	);
	assert.equal(parsed.entries[3]!.firstKeptId, "b");
	assert.deepEqual(parsed.entries.at(-1)!.edits, [{ targetId: "a", action: "omit" }]);
	assert.equal((parsed.entries[2]!.model![0] as ToolResultMessage).toolCallId, "call-1");
	const preview = transcriptPreview(parsed);
	assert.ok(preview.messages.some((message) => message.role === "marker"));
	assert.deepEqual(
		preview.messages.filter(({ steps }) => steps !== undefined),
		[{ role: "steps", text: "[tool: read]\n\nreadme", steps: 1 }],
		"a call and what came of it read as one line",
	);
});

it("carries an edit of the newest entry on a following native entry at EOF", () => {
	const parsed = parseTranscript(
		line(user("a", null, "remove this")) +
			line({ type: "context_edit", id: "b", parentId: "a", targetId: "a", replacement: null }),
		"pi",
	);
	assert.equal(parsed.entries.length, 2);
	assert.equal(parsed.entries[1]!.kind, "nibble.sessions.context");
	assert.deepEqual(parsed.entries[1]!.edits, [{ targetId: "a", action: "omit" }]);
});

it("rejects malformed native messages and replacement edits before import", () => {
	const parsed = parseTranscript(
		line(user("a", null, "question")) +
			line({
				...assistant("b", "a", "answer"),
				message: { ...assistant("b", "a", "answer").message, usage: "bad" },
			}),
		"pi",
	);
	assert.match(importedEntriesError(parsed.entries)!, /valid assistant message with content and usage/);
	assert.match(
		importedEntriesError([
			{
				sourceId: "a",
				kind: "pi.user",
				model: [{ role: "user", content: "valid", timestamp: 1 }],
			},
			{
				sourceId: "edit",
				kind: "nibble.sessions.context",
				edits: [{ targetId: "a", action: "replace" }],
			},
		])!,
		/replacement edit without a valid message/,
	);
});

it("normalizes legacy assistant metadata on the active branch", () => {
	const parsed = parseTranscript(
		line(user("a", null, "legacy question")) +
			line({
				type: "message",
				id: "b",
				parentId: "a",
				message: {
					role: "assistant",
					content: [{ type: "text", text: "legacy answer" }],
					provider: "zai",
					model: "glm-legacy",
					stopReason: "stop",
					timestamp: 2,
				},
			}),
		"omp",
	);
	assert.equal(importedEntriesError(parsed.entries), undefined);
	const legacy = parsed.entries[1]!.model![0] as AssistantMessage;
	assert.equal(legacy.api, "openai-completions");
	assert.equal(legacy.usage.totalTokens, 0);
	assert.equal(legacy.usage.cost.total, 0);
});

it("skips a crash-truncated final record with a visible warning", () => {
	const parsed = parseTranscript(`${line(user("a", null, "safe"))}{"type":"message"`, "pi");
	assert.equal(parsed.entries.length, 1);
	assert.match(parsed.warnings[0]!, /1 malformed JSONL record/);
});

it("converts Claude tool calls and tool results into native message pairs", () => {
	const parsed = parseTranscript(
		line({
			type: "user",
			uuid: "u1",
			parentUuid: null,
			timestamp: "2026-01-01T00:00:00Z",
			message: { role: "user", content: "Inspect it" },
		}) +
			line({
				type: "assistant",
				uuid: "a1",
				parentUuid: "u1",
				timestamp: "2026-01-01T00:00:01Z",
				message: {
					role: "assistant",
					model: "claude-test",
					stop_reason: "tool_use",
					content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "pwd" } }],
				},
			}) +
			line({
				type: "user",
				uuid: "u2",
				parentUuid: "a1",
				timestamp: "2026-01-01T00:00:02Z",
				message: {
					role: "user",
					content: [
						{ type: "tool_result", tool_use_id: "toolu_1", content: "/repo" },
						{ type: "text", text: "Continue" },
					],
				},
			}),
		"claude",
	);
	assert.deepEqual(
		parsed.entries.map((entry) => entry.kind),
		["pi.user", "pi.assistant", "pi.tool-result", "pi.user"],
	);
	const call = parsed.entries[1]!.model![0] as AssistantMessage;
	assert.equal(call.provider, "anthropic");
	assert.equal(call.stopReason, "toolUse");
	assert.deepEqual(call.content[0], { type: "toolCall", id: "toolu_1", name: "Bash", arguments: { command: "pwd" } });
	const result = parsed.entries[2]!.model![0] as ToolResultMessage;
	assert.equal(result.toolName, "Bash");
	assert.equal(result.toolCallId, "toolu_1");
	const continued = (parsed.entries[3]!.model![0] as UserMessage).content;
	assert.ok(Array.isArray(continued));
	assert.equal(continued[0]!.type, "text");
});

it("reads gzip archives without changing their bytes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "nibble-import-test-"));
	try {
		const path = join(dir, "session.jsonl.gz");
		const bytes = gzipSync(line(user("a", null, "archived")));
		writeFileSync(path, bytes);
		const before = readFileSync(path);
		const parsed = await readTranscript(path, "omp");
		assert.equal(parsed.entries.length, 1);
		assert.deepEqual(readFileSync(path), before);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
