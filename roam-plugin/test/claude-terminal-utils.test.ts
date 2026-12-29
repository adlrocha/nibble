import assert from "node:assert/strict";
import { it } from "node:test";
import { finalTerminalClose, terminalRetryDelay } from "../plugin/claude-terminal-utils.ts";

it("retries discovery races and transient disconnects but not unavailable or forbidden terminals", () => {
	assert.equal(finalTerminalClose(1008, "gone"), false);
	assert.equal(finalTerminalClose(1012, "restart"), false);
	assert.equal(finalTerminalClose(1008, "forbidden"), true);
	assert.equal(finalTerminalClose(1011, "unavailable"), true);
	assert.equal(finalTerminalClose(1000, "ended"), true);
});

it("backs off instead of spinning on a brief unavailable connection", () => {
	assert.equal(terminalRetryDelay(0), 500);
	assert.equal(terminalRetryDelay(1), 1000);
	assert.equal(terminalRetryDelay(2), 2000);
	assert.equal(terminalRetryDelay(20), 10_000);
});
