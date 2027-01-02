// Who may read the subscriptions on a real server, and what it makes of the records Omarchy wrote.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner, type PagePerson, person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Subscriptions } from "../plugin/contract.ts";
import { write, writeNothing, writeUsual } from "./records.node.ts";

let t: TestServer;
before(async () => {
	t = await testServer({ plugins: [fileURLToPath(new URL("../plugin/", import.meta.url))] }, context);
});
after(() => t?.close(context));

const readAs = async (who: PagePerson) =>
	(await t.client(who, context)).root(async (ctx) => (await ctx.get(Subscriptions, {})).read({}, ctx), context);
const read = async () => readAs(await owner(t, context));

it("lets in the owner alone, an Admin of the whole Pi neither", async () => {
	await writeUsual();
	const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const ann = await person(t, { name: "Ann", in: [pi], role: "admin" }, context);
	await assert.rejects(readAs(ann));
	assert.equal((await read()).length, 4);
});

it("lists the agents with a plan by name, and no account name", async () => {
	await writeUsual();
	const all = await read();
	assert.deepEqual(
		all.map(({ id }) => id),
		["claude", "grok", "opencode", "zai"],
	);
	assert.equal(JSON.stringify(all).includes("someone@example.com"), false);
	const zai = all.at(-1)!;
	assert.deepEqual(
		[zai.plan, zai.limits.map(({ label, used }) => [label, used])],
		[
			"Pro",
			[
				["Session (5-hour)", 0.58],
				["Weekly (7-day)", 0.95],
			],
		],
	);
	const grok = all[1]!;
	assert.deepEqual([grok.problem, grok.checkedAt], ["Sign-in expired. Start Grok to refresh it.", null]);
});

it("names a broken record, or one with a limit it can't read, and keeps the others", async () => {
	await write({
		"kimi.json": "{",
		"claude.json": { ready: true, name: "Claude", limits: [{ label: "Weekly", percent: "?" }] },
		"zai.json": { ready: true, name: "Z.ai", limits: [{ label: "Weekly", percent: 0.1, resetsAt: "" }] },
	});
	assert.deepEqual(
		(await read()).map(({ name, problem, limits }) => [name, problem, limits.length]),
		[
			["claude", "Couldn't read claude.json", 0],
			["kimi", "Couldn't read kimi.json", 0],
			["Z.ai", "", 1],
		],
	);
});

it("leaves out prepaid accounts, also when their check failed", async () => {
	const prepaid = { ready: true, limits: [], usageStatusText: "Balance check failed" };
	await write({
		"openrouter.json": { ...prepaid, balance: { remaining: 5 } },
		"fireworks.json": { ...prepaid, spend: { amount: 1 } },
	});
	assert.deepEqual(await read(), []);
});

it("answers with nothing where Omarchy keeps no records", async () => {
	await writeNothing();
	assert.deepEqual(await read(), []);
});
