// roam-test: plugins ./plugin
// A chat of a session started in a terminal, in Pi's own page: read when it comes in, unread once Claude answered again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, TEST_MODEL_PROVIDER, testModelProvider } from "@earendil-works/pi-roam/v1/testing";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

it("shows what Claude answered in a terminal as unread, but not what was there before", async () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "nibble-claude-")));
	const sessions = join(home, "fake", "sessions");
	for (const folder of [join(home, "work"), join(home, "run"), sessions])
		mkdirSync(folder, { recursive: true, mode: 0o700 });
	const environment = {
		HOME: home,
		NIBBLE_CLAUDE_BIN: here("fake-claude.mjs"),
		FAKE_CLAUDE: join(home, "fake"),
		XDG_RUNTIME_DIR: join(home, "run"),
	};
	const before = Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]]));
	Object.assign(process.env, environment);
	const run = (...args: string[]) =>
		execFileSync(environment.NIBBLE_CLAUDE_BIN, args, { cwd: join(home, "work"), encoding: "utf8" });
	const page = await openPage(
		{
			plugins: [TEST_MODEL_PROVIDER, here("../plugin/")],
			as: (server, ctx) => owner(server, ctx),
			viewport: DESKTOP,
			ownServer: "its environment names the stand-in claude",
		},
		context,
	);
	let pid: number | undefined;
	try {
		const { server, browser } = page;
		const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		await testModelProvider(server, { workspace: pi, by: page.as, name: "Pi's own" }, context);
		const id = /backgrounded · (\S+)/.exec(run("--bg", "--", "say before"))?.[1];
		const file = join(sessions, `${id}.json`);
		const row = JSON.parse(readFileSync(file, "utf8"));
		pid = row.pid;
		writeFileSync(file, JSON.stringify({ ...row, startedAt: 1 }));
		await page.open(`/at/w/${pi}?app=${CodingApp}`);
		const states = async () => String(await browser.evaluate("document.body.innerHTML"));
		const seen = async (what: RegExp, ms = 20_000) => {
			const end = Date.now() + ms;
			while (!what.test(await states())) {
				if (Date.now() > end) return false;
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			return true;
		};
		assert.ok(await seen(/say before/), "its chat is in the list");
		await new Promise((resolve) => setTimeout(resolve, 1_000));
		assert.doesNotMatch(await states(), /[Uu]nread/, "read so far");
		const typed = join(sessions, `${id}.in`);
		writeFileSync(typed, `${readFileSync(typed, "utf8")}${JSON.stringify("say after")}\n`);
		assert.ok(await seen(/[Uu]nread/), "unread after the answer");
	} finally {
		await page.close(context);
		if (pid !== undefined) process.kill(pid);
		for (const [name, value] of Object.entries(before))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(home, { recursive: true, force: true });
	}
});
