import assert from "node:assert/strict";
import { it } from "node:test";
import { mergeTranscriptPages } from "../plugin/claude-message-utils.ts";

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
