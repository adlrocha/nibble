// What Claude Code asks before it goes on, answered in Pi or in its terminal.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import {
	asked,
	chat,
	eventually,
	home,
	natives,
	pending,
	reply,
	replyAsEditor,
	restart,
	said,
	send,
	stop,
	transcript,
} from "./claude-pi.ts";

it("asks a person before a command, and tells Claude the answer", async () => {
	const session = await chat();
	await send(session, "ask touch a");
	const first = await asked();
	assert.equal(first.input.kind, "permission");
	assert.match(first.input.detail, /touch a/);
	await reply(first.request, { allow: true, note: "", answers: [] });
	await said(session, "Allowed touch a");
	await send(session, "ask touch b");
	await reply((await asked()).request, { allow: false, note: "not that one", answers: [] });
	await said(session, "not that one");
});

it("shows each question of a subagent that asks more than once", async () => {
	const session = await chat();
	await send(session, "twice touch c");
	for (const expected of [/touch c 1/, /touch c 2/]) {
		const { request, input } = await asked();
		assert.match(input.detail, expected);
		await reply(request, { allow: true, note: "", answers: [] });
	}
	await said(session, "Allowed touch c");
});

it("passes a person's choice to Claude's own question", async () => {
	const session = await chat();
	await send(session, "choose Red or Blue");
	const { request, input } = await asked();
	assert.deepEqual(
		input.questions[0]?.options.map(({ label }) => label),
		["Red", "Blue"],
	);
	await reply(request, { allow: true, note: "", answers: ["Blue"] });
	await said(session, "You chose Blue");
});

it("takes an answer that comes after a while", async () => {
	const session = await chat();
	await send(session, "ask touch f");
	const { request } = await asked();
	// Longer than the step sleeps between two looks at the terminal.
	await new Promise((resolve) => setTimeout(resolve, 5_000));
	await reply(request, { allow: true, note: "", answers: [] });
	await said(session, "Allowed touch f");
});

it("takes no answer from somebody who may only write in the chat", async () => {
	const session = await chat();
	await send(session, "ask touch g");
	const { request } = await asked();
	await assert.rejects(replyAsEditor(session, request, { allow: true, note: "", answers: [] }));
	assert.equal((await pending()).length, 1, "it still waits for an owner");
	assert.ok(!transcript().includes("Allowed"));
	await reply(request, { allow: true, note: "", answers: [] });
	await said(session, "Allowed touch g");
});

it("stops Claude after a restart too", async () => {
	const session = await chat();
	await send(session, "ask touch f");
	await asked();
	await restart();
	await eventually("the question is back", async () => (await pending()).length > 0);
	await stop(session);
	await eventually("Claude was interrupted", () => natives()[0]?.state === "done");
	assert.ok(!transcript().includes("Allowed"));
	await send(session, "say again");
	await said(session, "again");
});

it("withdraws a question the terminal answered", async () => {
	const session = await chat();
	await send(session, "ask touch d");
	await asked();
	writeFileSync(join(home, "fake", "terminal-says-yes"), "");
	await said(session, "Allowed touch d");
	await eventually("no question is left", async () => (await pending()).length === 0);
});

it("goes on with a turn after Pi restarts", async () => {
	const session = await chat();
	await send(session, "ask touch e");
	await asked();
	await restart();
	await reply((await asked()).request, { allow: true, note: "", answers: [] });
	await said(session, "Allowed touch e");
	assert.equal(natives().length, 1);
});
