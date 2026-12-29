import assert from "node:assert/strict";
import { it } from "node:test";
import { parseTranscript, transcriptPage } from "../plugin/claude-transcript.ts";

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

it("pages backwards in chronological order without duplicates", () => {
	const messages = Array.from({ length: 205 }, (_, index) => ({ id: `${index}`, role: "user", text: `${index}` }));
	const newest = transcriptPage(messages);
	assert.equal(newest.messages.length, 100);
	assert.equal(newest.messages.at(-1)!.text, "204");
	assert.equal(newest.nextBefore, 105);
	const older = transcriptPage(messages, newest.nextBefore);
	assert.equal(older.messages[0]!.text, "5");
	assert.equal(older.nextBefore, 5);
	const oldest = transcriptPage(messages, older.nextBefore);
	assert.deepEqual(
		oldest.messages.map(({ text }) => text),
		["0", "1", "2", "3", "4"],
	);
	assert.equal(oldest.nextBefore, undefined);
});
