// Turns of a chat with Claude Code: its steps, Stop, and the same native session from one to the next.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { STEP_TOOL } from "../plugin/claude-contract.ts";
import { calls, chat, eventually, home, native, natives, said, send, stop, transcript } from "./claude-pi.ts";

it("starts a session, goes on in it, and shows its steps", async () => {
	const session = await chat();
	await send(session, "run ls");
	const view = await said(session, "Ran ls");
	const steps = view.entries.flatMap(({ model }) => model ?? []).filter((one) => one.role === "toolResult");
	assert.equal(steps.length, 1);
	assert.ok(steps[0]?.role === "toolResult" && steps[0].toolName === STEP_TOOL && !steps[0].isError);
	await send(session, "say two\nlines ✨\nsay done");
	await said(session, "done");
	assert.equal(natives().length, 1, "the second message goes to the same native session");
	assert.equal(calls().filter(([first]) => first === "--bg").length, 1);
});

it("gets the result of each step Claude runs at the same time, and is idle once Claude is done", async () => {
	const session = await chat();
	await send(session, "together checks");
	const view = await said(session, "Ran all of checks");
	const steps = view.entries.flatMap(({ model }) => model ?? []).filter((one) => one.role === "toolResult");
	assert.deepEqual(
		steps.map((one) => one.role === "toolResult" && !one.isError),
		[true, true, true],
	);
});

it("interrupts Claude on Stop and takes the next message in the same session", async () => {
	const session = await chat();
	await send(session, "slow work");
	await eventually("Claude works", () => natives()[0]?.state === "working");
	await eventually("it said so", () => transcript().includes("Working on it"));
	await stop(session);
	await eventually("Claude was interrupted", () => natives()[0]?.state === "done");
	await send(session, "say again");
	await said(session, "again");
	assert.equal(natives().length, 1);
});

it("stops Claude also where its terminal opens slowly and nobody has the chat open", async () => {
	const session = await chat();
	await send(session, "slow work");
	await eventually("it said so", () => transcript().includes("Working on it"));
	writeFileSync(join(home, "fake", "slow-attach"), "");
	await stop(session);
	await eventually("Claude was interrupted", () => natives()[0]?.state === "done", 12_000);
});

it("stops a message that is still being given to a session Claude has to start again", async () => {
	const session = await chat();
	await send(session, "say one");
	await said(session, "one");
	const [row] = natives();
	native("stop", row!.id);
	native("rm", row!.id);
	writeFileSync(join(home, "fake", "slow-start"), "");
	await send(session, "slow work");
	await eventually("Claude is started again", () => calls().filter(([first]) => first === "--bg").length === 2);
	await stop(session);
	await eventually("Claude was started and interrupted", () => natives()[0]?.state === "done");
	assert.ok(transcript().includes("[Request interrupted by user]"));
	rmSync(join(home, "fake", "slow-start"));
	await send(session, "say again");
	await said(session, "again");
});

it("goes on with a session that has no process, with another model where one is picked", async () => {
	const session = await chat("opus");
	await send(session, "say one");
	await said(session, "one");
	const [row] = natives();
	native("stop", row!.id);
	await send(session, "say three");
	await said(session, "three");
	const resumed = calls().findLast(([first]) => first === "--bg")!;
	assert.deepEqual(resumed.slice(0, 5), ["--bg", "--resume", row!.sessionId, "--model", "opus"]);
	assert.equal(natives().length, 1);
});
