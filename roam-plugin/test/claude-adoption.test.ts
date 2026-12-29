import assert from "node:assert/strict";
import { it } from "node:test";
import { persistClaudeMapping } from "../plugin/claude-adoption.ts";
import type { ClaudeSessionId } from "../plugin/claude-contract.ts";

it("removes a wrapper whose first mapping write fails, so the retry leaves one entry", async () => {
	const wrappers = new Set<ClaudeSessionId>();
	const thing = "thing" as ClaudeSessionId;
	const make = async () => {
		wrappers.add(thing);
		return thing;
	};
	const remove = async (id: ClaudeSessionId) => {
		wrappers.delete(id);
	};
	await assert.rejects(
		persistClaudeMapping({
			make,
			put: async () => {
				throw new Error("mapping failed");
			},
			remove,
		}),
		/mapping failed/,
	);
	assert.equal(wrappers.size, 0);
	await persistClaudeMapping({ make, put: async () => {}, remove });
	assert.equal(wrappers.size, 1);
});
