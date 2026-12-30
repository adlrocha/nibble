// An update of the plugin in a Pi that had the first Claude dashboard: Pi lists its entries no more, and Claude's sessions come in.
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, ThingsList, until, Workspace } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { FirstClaudeSession } from "../plugin/claude-contract.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

it("shows Claude's sessions in place of the first dashboard's entries", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "nibble-upgrade-")));
	for (const name of ["work", "fake", "run"]) mkdirSync(join(home, name), { mode: 0o700 });
	Object.assign(process.env, {
		HOME: home,
		NIBBLE_CLAUDE_BIN: at("fake-claude.mjs"),
		FAKE_CLAUDE: join(home, "fake"),
		XDG_RUNTIME_DIR: join(home, "run"),
	});
	execFileSync(at("fake-claude.mjs"), ["--bg", "--", "say from before"], { cwd: join(home, "work") });
	const sessions = join(home, "fake", "sessions");
	const file = join(sessions, readdirSync(sessions).find((name) => name.endsWith(".json"))!);
	const native = JSON.parse(readFileSync(file, "utf8"));
	// As old as one the look takes for somebody else's.
	writeFileSync(file, JSON.stringify({ ...native, startedAt: 1 }));
	// Below the package, whose Pi Roam both versions are built with.
	const installed = join(mkdtempSync(at("../.upgrade-")), "nibble-sessions");
	cpSync(at("first-dashboard"), installed, { recursive: true });
	const t = await testServer({ plugins: [installed, TEST_MODEL_PROVIDER] }, context);
	try {
		const owner = await machineOwner(t, context);
		const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		// Claude is offered next to another provider.
		await testModelProvider(t, { workspace: pi, by: owner, name: "Pi's own" }, context);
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
		await client.root(async (ctx) => {
			const { children } = await ctx.get(Workspace, { workspace: pi });
			const isIn = ({ name }: { name: string }) => name === "say from before";
			await until(children, ({ rows }) => rows.some(isIn), within("the session's chat", ctx));
		}, context);
	} finally {
		await t.close(context);
		if (native.pid !== undefined) process.kill(native.pid);
		rmSync(join(installed, ".."), { recursive: true });
		rmSync(home, { recursive: true, force: true });
	}
});
