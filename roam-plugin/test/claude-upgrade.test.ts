// An update of the plugin in a Pi that had the first Claude dashboard: its entries go, whatever was archived there.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, idOf, ThingsList, until } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner as machineOwner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { FirstClaudeSession } from "../plugin/claude-contract.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

it("takes the first dashboard's entries out of Pi", async () => {
	const home = mkdtempSync(join(tmpdir(), "nibble-upgrade-"));
	for (const name of ["fake", "run"]) mkdirSync(join(home, name), { mode: 0o700 });
	Object.assign(process.env, {
		HOME: home,
		NIBBLE_CLAUDE_BIN: at("fake-claude.mjs"),
		FAKE_CLAUDE: join(home, "fake"),
		XDG_RUNTIME_DIR: join(home, "run"),
	});
	// Below the package, whose Pi Roam both versions are built with.
	const installed = join(mkdtempSync(at("../.upgrade-")), "nibble-sessions");
	cpSync(at("first-dashboard"), installed, { recursive: true });
	const t = await testServer({ plugins: [installed] }, context);
	try {
		const owner = await machineOwner(t, context);
		const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const [row] = await (await t.client(owner, context)).root(async (ctx) => {
			const things = await ctx.get(ThingsList, { workspace: pi, kind: FirstClaudeSession.name, from: "" });
			return (await until(things.list, ({ rows }) => rows.length === 1, within("the old entry", ctx))).rows;
		}, context);
		const old = idOf(FirstClaudeSession, row!)!;
		const kept = () => t.host.root(async (ctx) => (await ctx.get(Things, {})).factsOf({ rows: [old] }, ctx), context);
		assert.equal((await kept()).length, 1);
		rmSync(installed, { recursive: true });
		cpSync(at("../plugin"), installed, { recursive: true });
		await t.apply(context);
		for (const end = Date.now() + 15_000; (await kept()).length > 0; await new Promise((go) => setTimeout(go, 100)))
			assert.ok(Date.now() < end, "the old entry is still in Pi");
	} finally {
		await t.close(context);
		rmSync(join(installed, ".."), { recursive: true });
		rmSync(home, { recursive: true, force: true });
	}
});
