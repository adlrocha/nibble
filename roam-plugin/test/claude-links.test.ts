// Which chat stands for which native session, where something went wrong or tells of it twice.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { NO_HISTORY } from "../plugin/claude-contract.ts";
import { chats, eventually, home, inputs, native, natives, said, store } from "./claude-pi.ts";

it("keeps a chat's session when a subagent tells of it, and brings a chat in anew that lacks its history", async () => {
	native("--bg", "--", "say from the terminal");
	const [row] = natives();
	writeFileSync(join(home, "fake", "sessions", `${row!.id}.json`), JSON.stringify({ ...row, startedAt: 1 }));
	const chatNow = async () => (await chats()).find(({ name }) => name === "say from the terminal")?.workspace;
	await eventually("a chat for it", async () => (await chatNow()) !== undefined);
	const first = (await chatNow())!;
	await said(sessionOf(first), "from the terminal");
	const linked = () => store(async (links, ctx) => (await links.list({}, ctx)).map((link) => ({ ...link })));
	await eventually("its history is in", async () => (await linked())[0]!.through > 0);

	const [link] = await linked();
	await store((links, ctx) => links.put({ ...link!, through: 1, isMain: false }, ctx));
	assert.deepEqual(await linked(), [link], "the chat's own link stays");

	// As the server leaves it when it ends while the history goes in.
	await store((links, ctx) => links.put({ ...link!, through: NO_HISTORY }, ctx));
	await eventually("a new chat in its place", async () => ![undefined, first].includes(await chatNow()));
	const again = (await chatNow())!;
	assert.deepEqual(inputs(await said(sessionOf(again), "from the terminal")), ["say from the terminal"]);
	assert.equal((await chats()).filter(({ name }) => name === "say from the terminal").length, 1);
	assert.equal(natives().length, 1);
});
