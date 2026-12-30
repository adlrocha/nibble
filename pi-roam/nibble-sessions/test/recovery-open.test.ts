// Recovering from the app opens the new chat, and the next time the same button opens that chat: the app, its history
// and the chat are different pages, so this needs the whole one.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type Browser, DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

const PLUGIN = fileURLToPath(new URL("../plugin/", import.meta.url));
const NIBBLE = process.env.NIBBLE_BIN ?? fileURLToPath(new URL("../../../target/debug/nibble", import.meta.url));
const button = (words: string) =>
	`[...document.querySelectorAll("button, a")].find((one) => (one.textContent + (one.getAttribute("aria-label") ?? "")).includes(${JSON.stringify(words)}))`;

type App = {
	readonly browser: Browser;
	readonly home: string;
	readonly press: (words: string) => Promise<void>;
	readonly address: () => Promise<string>;
};

/** The app over a history of two pi sessions. While `<home>/hold` is there, nibble answers nothing about one session. */
async function inApp(use: (app: App) => Promise<void>): Promise<void> {
	const before = { HOME: process.env.HOME, NIBBLE_BIN: process.env.NIBBLE_BIN };
	const home = mkdtempSync(join(tmpdir(), "nibble-open-"));
	const folder = join(home, ".pi", "agent", "sessions", "--repo--");
	const cwd = join(home, "repo");
	for (const path of [folder, cwd]) mkdirSync(path, { recursive: true });
	for (const [at, text] of ["tidy the shed", "paint the fence"].entries()) {
		const id = `55555555-5555-4555-8555-55555555555${at}`;
		const timestamp = "2026-01-01T00:00:00Z";
		const message = { role: "user", content: [{ type: "text", text }], timestamp: 1 };
		const records = [
			{ type: "session", version: 3, id, timestamp, cwd },
			{ type: "message", id: "a", parentId: null, timestamp, message },
		];
		writeFileSync(
			join(folder, `2026-01-01T00-00-00-000Z_${id}.jsonl`),
			// The second one lost its end in a crash.
			records.map((one) => `${JSON.stringify(one)}\n`).join("") + (at === 1 ? '{"type":"mess' : ""),
		);
	}
	const nibble = join(home, "nibble");
	writeFileSync(
		nibble,
		`#!/bin/sh\nif [ "$2" = info ] && [ -e "${home}/hold" ]; then touch "${home}/held"; while [ -e "${home}/hold" ]; do sleep 0.05; done; fi\nexec "${NIBBLE}" "$@"\n`,
		{ mode: 0o755 },
	);
	Object.assign(process.env, { HOME: home, NIBBLE_BIN: nibble });
	const page = await openPage(
		{ plugins: [PLUGIN], as: owner, viewport: DESKTOP, ownServer: "its own home folder" },
		context,
	);
	try {
		const { browser } = page;
		const press = async (words: string) => {
			await browser.wait(`${button(words)} !== undefined`);
			await browser.evaluate(`${button(words)}.click()`);
		};
		await page.open("/");
		await press("Nibble sessions");
		await use({ browser, home, press, address: () => browser.evaluate<string>("location.href") });
		assert.deepEqual(browser.errors, []);
	} finally {
		rmSync(join(home, "hold"), { force: true });
		await page.close(context);
		for (const [name, value] of Object.entries(before))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(home, { recursive: true, force: true });
	}
}

it("recovers a session once, and opens its chat from then on", () =>
	inApp(async ({ browser, press, address }) => {
		await press("tidy the shed");
		await browser.wait(`${button("Recover as a chat")} !== undefined`);
		const app = await address();
		await press("Recover as a chat");
		await browser.wait(
			`location.href !== ${JSON.stringify(app)} && !location.pathname.startsWith("/at/") && document.body.innerText.includes("tidy the shed")`,
		);
		const chat = await address();
		await browser.open(app);
		await press("tidy the shed");
		await press("Open chat");
		await browser.wait(`location.href === ${JSON.stringify(chat)}`);
	}));

it("stays with the session somebody went on to, and says later what the recovered one lacks", () =>
	inApp(async ({ browser, home, press, address }) => {
		await press("paint the fence");
		await browser.wait(`document.querySelector("article") !== null`);
		const app = await address();
		writeFileSync(join(home, "hold"), "");
		await press("Recover as a chat");
		while (!existsSync(join(home, "held"))) await new Promise((resolve) => setTimeout(resolve, 20));
		await press("tidy the shed");
		rmSync(join(home, "hold"));
		// The row knows of its chat as soon as the recovery is over.
		await browser.wait(`document.querySelectorAll("[data-has-chat]").length === 1`);
		assert.equal(await address(), app, "the app is still there");
		await press("paint the fence");
		await browser.wait(`${button("Open chat")} !== undefined`);
		await browser.wait(`document.body.innerText.includes("Recovered as a native Pi Roam session.")`);
	}));
