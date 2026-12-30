// An update of the plugin in a Pi that had the first Claude dashboard: Pi lists its entries no more.
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, ThingsList, until } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { owner as machineOwner, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { FirstClaudeSession } from "../plugin/claude-contract.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

it("lists the first dashboard's entries no more", async () => {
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
		const client = await t.client(owner, context);
		const listed = (count: number) =>
			client.root(async (ctx) => {
				const things = await ctx.get(ThingsList, { workspace: pi, kind: FirstClaudeSession.name, from: "" });
				await until(things.list, ({ rows }) => rows.length === count, within(`${count} old entries`, ctx));
			}, context);
		await listed(1);
		rmSync(installed, { recursive: true });
		cpSync(at("../plugin"), installed, { recursive: true });
		await t.apply(context);
		await listed(0);
	} finally {
		await t.close(context);
		rmSync(join(installed, ".."), { recursive: true });
		rmSync(home, { recursive: true, force: true });
	}
});
