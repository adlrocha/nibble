// Which chat stands for which native session, where something went wrong or tells of it twice.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { historyOf } from "../plugin/claude-history.ts";
import { ClaudeLog } from "../plugin/claude-log.ts";
import { SessionImporter } from "../plugin/recovery-contract.ts";
import { answers, chat, chats, eventually, home, inputs, native, natives, said, send, store } from "./claude-pi.ts";

const linked = () => store(async (links, ctx) => (await links.list({}, ctx)).map((link) => ({ ...link })));

it("keeps a chat's session when a subagent tells of it", async () => {
	native("--bg", "--", "say from the terminal");
	const [row] = natives();
	writeFileSync(join(home, "fake", "sessions", `${row!.id}.json`), JSON.stringify({ ...row, startedAt: 1 }));
	await eventually("a chat with its history", async () => (await linked())[0]?.isPending === false);
	const [link] = await linked();
	await store((links, ctx) => links.put({ ...link!, through: 1, isMain: false }, ctx));
	assert.deepEqual(await linked(), [link]);
	assert.equal((await chats()).filter(({ name }) => name === "say from the terminal").length, 1);
});

it("puts the rest of a chat's history in where that stopped halfway", async () => {
	native("--bg", "--", "run ls");
	const [row] = natives();
	const { sessionId } = row!;
	await eventually("Claude is done", () => natives()[0]?.state === "done");
	const events = await new ClaudeLog(sessionId).read();
	const entries = historyOf(events);
	assert.ok(entries.length > 2);

	// As a server that ended halfway leaves it.
	const session = await chat();
	const workspace = session as string as WorkspaceId;
	await store(async (_links, ctx) => {
		const importer = await ctx.get(SessionImporter, { session });
		await importer.write!({ entries: entries.slice(0, 2) }, ctx);
		importer.release();
	});
	const through = events.at(-1)!.to;
	await store((links, ctx) =>
		links.put({ sessionId, workspace, through, isMain: true, isGone: false, isPending: true }, ctx),
	);
	await eventually("its history is whole", async () => (await linked())[0]?.isPending === false);
	const view = await said(session, "Ran ls");
	assert.deepEqual(inputs(view), ["run ls"]);
	assert.equal(answers(view).filter((one) => one === "Ran ls").length, 1);
	assert.equal((await linked())[0]!.workspace, workspace, "it is still the same chat");
});

it("puts no older history in after somebody wrote in the chat", async () => {
	const session = await chat();
	await send(session, "say first");
	await said(session, "first");
	const history = Array.from({ length: 120 }, (_, at) => ({
		sourceId: String(at),
		kind: "pi.user" as const,
		model: [{ role: "user" as const, content: `old ${at}`, timestamp: at + 1 }],
	}));
	const result = await store(async (_links, ctx) => {
		const importer = await ctx.get(SessionImporter, { session });
		try {
			return await importer.write!({ entries: history, resumes: true }, ctx);
		} finally {
			importer.release();
		}
	});
	assert.equal(result.entries, 0);
	assert.deepEqual(inputs(await said(session, "first")), ["say first"]);

	// Written while the batches go in: whatever is older stops there.
	const busy = await chat();
	const [filled] = await Promise.all([
		store(async (_links, ctx) => {
			const importer = await ctx.get(SessionImporter, { session: busy });
			try {
				return await importer.write!({ entries: history, resumes: true }, ctx);
			} finally {
				importer.release();
			}
		}),
		send(busy, "say second"),
	]);
	const all = inputs(await said(busy, "second"));
	const own = all.indexOf("say second");
	assert.equal(own, all.length - 1, "nothing older comes after it");
	assert.equal(all.at(-2), filled.entries === 0 ? undefined : `old ${filled.entries - 1}`);
});
