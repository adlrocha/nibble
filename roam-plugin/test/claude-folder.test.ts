// A chat in a folder Claude Code refuses, such as the home folder new chats start in: it asks for another and goes on.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import {
	asked,
	calls,
	chat,
	errorsIn,
	eventually,
	folder,
	home,
	native,
	natives,
	pending,
	reply,
	restart,
	said,
	send,
	stop,
	viewOf,
} from "./claude-pi.ts";

const choose = async (answer: string) => reply((await asked()).request, { allow: true, note: "", answers: [answer] });
const cwds = () => natives().map((row) => realpathSync(row.cwd));

it("asks where to work instead of failing in the home folder, and goes on there", async () => {
	native("--bg", "--", "say earlier");
	const session = await chat("default", home);
	await send(session, "say hello");
	const { input } = await asked();
	assert.equal(input.kind, "questions");
	assert.deepEqual(
		input.questions[0]?.options.map(({ label }) => label),
		["~/work"],
		"the folders Claude worked in",
	);
	await choose("~/work");
	await said(session, "hello");
	assert.deepEqual(cwds(), [folder, folder]);
	await send(session, "say more");
	await said(session, "more");
	assert.equal((await pending()).length, 0, "it asks once");
	assert.equal(natives().length, 2, "the chat goes on in its one session");
});

it("asks again after an answer it can't use, and takes a folder of one's own", async () => {
	const own = join(home, "own");
	const untrusted = join(home, "untrusted");
	for (const path of [own, untrusted]) mkdirSync(path);
	writeFileSync(join(untrusted, ".untrusted"), "");
	const session = await chat("default", home);
	await send(session, "say hello");
	await choose(join(home, "missing"));
	await eventually("it says why", async () => /missing/.test((await asked()).input.questions[0]?.question ?? ""));
	await choose(untrusted);
	await eventually("it says how", async () =>
		/open `claude` in ~\/untrusted/i.test((await asked()).input.questions[0]?.question ?? ""),
	);
	await choose("~/own");
	await said(session, "hello");
	assert.deepEqual(cwds(), [own]);
});

it("takes the answer after Pi restarts", async () => {
	const session = await chat("default", home);
	await send(session, "say hello");
	await asked();
	await restart();
	await choose(folder);
	await said(session, "hello");
});

it("ends with what to do when nobody chooses, and asks at the next message", async () => {
	const session = await chat("default", home);
	await send(session, "say hello");
	await reply((await asked()).request, { allow: false, note: "", answers: [] });
	const view = await viewOf(session, (now) => errorsIn(now).length > 0, "the reason");
	assert.match(errorsIn(view)[0]!, /folder/);
	await send(session, "say again");
	await asked();
	await stop(session);
	await eventually("the question is gone", async () => (await pending()).length === 0);
	assert.equal(natives().length, 0);
	assert.ok(calls().every(([first]) => first === "--bg"));
});

it("says what Claude says where a session's own folder is refused later: another one wouldn't help", async () => {
	const session = await chat();
	await send(session, "say one");
	await said(session, "one");
	native("stop", natives()[0]!.id);
	writeFileSync(join(folder, ".untrusted"), "");
	await send(session, "say two");
	const view = await viewOf(session, (now) => errorsIn(now).length > 0, "the reason");
	assert.match(errorsIn(view)[0]!, /accept the trust prompt/);
	assert.equal((await pending()).length, 0);
});
