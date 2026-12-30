// Native sessions started in a terminal, as chats.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { sessionOf, until, Workspace } from "@earendil-works/pi-roam/v1";
import { ClaudeNewChats } from "../plugin/claude-contract.ts";
import {
	asOwner,
	calls,
	chats,
	eventually,
	home,
	inputs,
	native,
	natives,
	pi,
	said,
	send,
	transcript,
} from "./claude-pi.ts";

it("brings a terminal's session in with its history, follows it, and lets go of it when the chat is deleted", async () => {
	native("--bg", "--", "say from the terminal");
	const [row] = natives();
	// As old as one the look takes for somebody else's.
	writeFileSync(join(home, "fake", "sessions", `${row!.id}.json`), JSON.stringify({ ...row, startedAt: 1 }));
	await eventually("a chat for it", async () => (await chats()).some(({ name }) => name === "say from the terminal"));
	const found = (await chats()).find(({ name }) => name === "say from the terminal")!;
	const session = sessionOf(found.workspace);
	assert.deepEqual(inputs(await said(session, "from the terminal")), ["say from the terminal"]);

	// Its owner's page gives it a first read mark, once.
	await asOwner(async (ctx) => {
		const fresh = await ctx.get(ClaudeNewChats, {});
		await until(fresh.chats, (list) => list.some(({ workspace }) => workspace === found.workspace), ctx);
		await fresh.marked({ workspace: found.workspace }, ctx);
		await until(fresh.chats, (list) => list.length === 0, ctx);
	});

	// Typed in the terminal: it shows up once, and nothing is typed back.
	const typed = join(home, "fake", "sessions", `${row!.id}.in`);
	writeFileSync(typed, `${readFileSync(typed, "utf8")}${JSON.stringify("say typed there")}\n`);
	const view = await said(session, "typed there");
	assert.equal(inputs(view).filter((one) => one === "say typed there").length, 1);
	const attached = () => calls().filter(([first]) => first === "attach").length;
	assert.equal(attached(), 0);

	// The same words written in Pi are a message of their own.
	await send(session, "say typed there");
	await eventually("it reached Claude", () => transcript().split("say typed there").length === 3);
	assert.equal(attached(), 1);

	// And the chat answers in it.
	await send(session, "say typed here");
	await said(session, "typed here");
	assert.equal(natives().length, 1);

	const archive = (archived: boolean) =>
		asOwner(async (ctx) =>
			(await ctx.get(Workspace, { workspace: pi })).archiveWorkspace!({ workspace: found.workspace, archived }, ctx),
		);
	await archive(true);
	await new Promise((resolve) => setTimeout(resolve, 7_000));
	assert.equal(natives().length, 1, "archiving leaves the native session alone");
	assert.ok(!(await chats()).some(({ name }) => name === "say from the terminal"), "and it does not come back");
	await archive(false);
	await asOwner(async (ctx) =>
		(await ctx.get(Workspace, { workspace: pi })).removeWorkspace!({ workspace: found.workspace }, ctx),
	);
	await eventually("it left Claude's list", () => natives().length === 0);
	assert.ok(transcript().includes("from the terminal"), "its transcript stays");

	// Somebody takes it up again: it is theirs now.
	native("--bg", "--resume", row!.sessionId, "--", "say back again");
	await new Promise((resolve) => setTimeout(resolve, 7_000));
	assert.ok(natives()[0]?.pid !== undefined, "it is left alone");
	assert.ok(!existsSync(join(home, ".nibble", "sessions", "roam")), "nibble reads Claude's own, and gets no copy");
});
