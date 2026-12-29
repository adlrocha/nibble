import assert from "node:assert/strict";
import { it } from "node:test";
import { mergeTranscriptPages, prependOlderMessages, preserveEvictedMessages } from "../plugin/claude-message-utils.ts";

it("keeps one copy when the newest window moves over older messages", () => {
	const message = (id: string) => ({ id, role: "user", text: id });
	const merged = mergeTranscriptPages(
		[message("1"), message("2"), message("3")],
		[message("3"), message("4"), message("5")],
	);
	assert.deepEqual(
		merged.map(({ id }) => id),
		["1", "2", "3", "4", "5"],
	);
});

it("preserves a message evicted by an append so the next older page leaves no gap", () => {
	const message = (id: number) => ({ id: `${id}`, role: "user", text: `${id}` });
	const older = preserveEvictedMessages([], [message(105), message(204)], [message(106), message(205)]);
	assert.deepEqual(
		older.map(({ id }) => id),
		["105", "204"],
	);
	const shown = mergeTranscriptPages(older, [message(106), message(205)]);
	assert.ok(shown.some(({ id }) => id === "105"));
});

it("deduplicates an older page against the retained range", () => {
	const message = (id: string) => ({ id, role: "user", text: id });
	const merged = prependOlderMessages([message("2"), message("3")], [message("4")], [message("1"), message("2")]);
	assert.deepEqual(
		merged.map(({ id }) => id),
		["1", "2", "3"],
	);
});
