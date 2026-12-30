import assert from "node:assert/strict";
import { it } from "node:test";
import { mergeTranscriptPages, preserveEvictedMessages } from "../plugin/claude-message-utils.ts";
import { assistantAnsweredAt, parseTranscript, transcriptPage } from "../plugin/claude-transcript.ts";

const message = (uuid: string, parentUuid: string | null, text: string, extra = {}) =>
	JSON.stringify({
		type: "user",
		uuid,
		parentUuid,
		timestamp: "2026-01-01T00:00:00Z",
		message: { role: "user", content: text },
		...extra,
	});

it("renders the newest main branch across unrendered records and tolerates a partial tail", () => {
	const lines = [
		message("one", null, "First"),
		JSON.stringify({ type: "progress", uuid: "middle", parentUuid: "one", data: {} }),
		JSON.stringify({
			type: "assistant",
			uuid: "two",
			parentUuid: "middle",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "Answer" },
					{ type: "tool_use", name: "Read", input: { path: "/tmp/a" } },
					{ type: "thinking", thinking: "Considering" },
				],
			},
		}),
		message("old-branch", "one", "Old", { isSidechain: true }),
		message("three", "two", "Latest"),
		'{"type":"user","uuid":"cut',
	];
	const rendered = parseTranscript(lines.join("\n"));
	assert.deepEqual(
		rendered.map(({ role, text }) => [role, text]),
		[
			["user", "First"],
			["assistant", "Answer"],
			["tool", '{\n  "path": "/tmp/a"\n}'],
			["thinking", "Considering"],
			["user", "Latest"],
		],
	);
	assert.equal(rendered[2]!.tool, "Read");
});

it("handles tool results, unknown records and an empty transcript", () => {
	const rendered = parseTranscript(
		[
			JSON.stringify({ type: "summary", summary: "ignored" }),
			JSON.stringify({
				type: "user",
				uuid: "result",
				parentUuid: null,
				message: { content: [{ type: "tool_result", content: [{ type: "text", text: "file contents" }] }] },
			}),
		].join("\n"),
	);
	assert.deepEqual(
		rendered.map(({ role, tool, text }) => ({ role, tool, text })),
		[{ role: "tool", tool: "Result", text: "file contents" }],
	);
	assert.deepEqual(parseTranscript(""), []);
	assert.deepEqual(parseTranscript("null\n[]\n42\n{}"), []);
});

it("counts final text answers but not thinking or tool-call steps", () => {
	const timestamp = (hour: number) => `2026-01-01T0${hour}:00:00Z`;
	const lines = [
		JSON.stringify({
			type: "assistant",
			timestamp: timestamp(1),
			message: { id: "thinking", content: [{ type: "thinking", thinking: "working" }] },
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: timestamp(2),
			message: {
				id: "tool",
				stop_reason: "tool_use",
				content: [{ type: "text", text: "Checking" }, { type: "tool_use" }],
			},
		}),
		JSON.stringify({
			type: "assistant",
			timestamp: timestamp(3),
			message: { id: "answer", content: [{ type: "text", text: "Done" }] },
		}),
	];
	assert.equal(assistantAnsweredAt(lines.join("\n")), Date.parse(timestamp(3)));
	assert.equal(assistantAnsweredAt(lines.slice(0, 2).join("\n")), 0);
	assert.equal(
		assistantAnsweredAt(
			JSON.stringify({
				type: "assistant",
				timestamp: timestamp(2),
				message: { stop_reason: "tool_use", content: [{ type: "text", text: "Checking" }, { type: "tool_use" }] },
			}),
		),
		0,
	);
});

it("pages backwards with stable message-ID cursors", () => {
	const messages = Array.from({ length: 205 }, (_, index) => ({ id: `${index}`, role: "user", text: `${index}` }));
	const document = { messages, branch: "204" };
	const newest = transcriptPage(document);
	assert.equal(newest.messages.length, 100);
	assert.equal(newest.messages.at(-1)!.text, "204");
	assert.equal(newest.nextBeforeId, "105");
	const older = transcriptPage(document, newest.nextBeforeId);
	assert.equal(older.messages[0]!.text, "5");
	assert.equal(older.nextBeforeId, "5");
	const oldest = transcriptPage(document, older.nextBeforeId);
	assert.deepEqual(
		oldest.messages.map(({ text }) => text),
		["0", "1", "2", "3", "4"],
	);
	assert.equal(oldest.nextBeforeId, undefined);
	assert.throws(() => transcriptPage(document, "not-on-this-branch"), /no longer on the current branch/);
});

it("keeps every message after an append moves the newest page boundary", () => {
	const messages = Array.from({ length: 205 }, (_, index) => ({ id: `${index}`, role: "user", text: `${index}` }));
	const previousLatest = messages.slice(105);
	const nextMessages = [...messages, { id: "205", role: "user", text: "205" }];
	const nextLatest = nextMessages.slice(106);
	const evicted = preserveEvictedMessages([], previousLatest, nextLatest);
	const olderPage = transcriptPage({ messages: nextMessages, branch: "205" }, "105");
	const shown = mergeTranscriptPages([...olderPage.messages, ...evicted], nextLatest);
	assert.deepEqual(
		shown.map(({ id }) => Number(id)),
		Array.from({ length: 201 }, (_, index) => index + 5),
	);
	const oldestPage = transcriptPage({ messages: nextMessages, branch: "205" }, olderPage.nextBeforeId);
	const whole = mergeTranscriptPages([...oldestPage.messages, ...olderPage.messages, ...evicted], nextLatest);
	assert.deepEqual(
		whole.map(({ id }) => Number(id)),
		Array.from({ length: 206 }, (_, index) => index),
	);
});
