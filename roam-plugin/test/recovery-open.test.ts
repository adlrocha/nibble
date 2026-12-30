// Recovering from the app opens the new chat, and the next time the same button opens that chat: the app, its history
// and the chat are different pages, so this needs the whole one.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { DESKTOP, openPage, owner } from "@earendil-works/pi-roam/v1/testing";

const PLUGIN = fileURLToPath(new URL("../plugin/", import.meta.url));
const NIBBLE = process.env.NIBBLE_BIN ?? fileURLToPath(new URL("../../target/debug/nibble", import.meta.url));
const button = (words: string) =>
	`[...document.querySelectorAll("button, a")].find((one) => (one.textContent + (one.getAttribute("aria-label") ?? "")).includes(${JSON.stringify(words)}))`;

it("recovers a session once, and opens its chat from then on", async () => {
	const before = { HOME: process.env.HOME, NIBBLE_BIN: process.env.NIBBLE_BIN };
	const home = mkdtempSync(join(tmpdir(), "nibble-open-"));
	const folder = join(home, ".pi", "agent", "sessions", "--repo--");
	const cwd = join(home, "repo");
	for (const path of [folder, cwd]) mkdirSync(path, { recursive: true });
	const sessionId = "55555555-5555-4555-8555-555555555555";
	const timestamp = "2026-01-01T00:00:00Z";
	const message = { role: "user", content: [{ type: "text", text: "tidy the shed" }], timestamp: 1 };
	const records = [
		{ type: "session", version: 3, id: sessionId, timestamp, cwd },
		{ type: "message", id: "a", parentId: null, timestamp, message },
	];
	writeFileSync(
		join(folder, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`),
		records.map((one) => `${JSON.stringify(one)}\n`).join(""),
	);
	Object.assign(process.env, { HOME: home, NIBBLE_BIN: NIBBLE });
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
		const address = () => browser.evaluate<string>("location.href");
		await page.open("/");
		await press("Nibble sessions");
		await press("tidy the shed");
		await browser.wait(`${button("Recover as a chat")} !== undefined`);
		const app = await address();
		await press("Recover as a chat");
		await browser.wait(`location.href !== ${JSON.stringify(app)}`);
		await browser.wait(`!location.pathname.startsWith("/at/") && document.body.innerText.includes("tidy the shed")`);
		const chat = await address();
		await browser.open(app);
		await press("tidy the shed");
		await press("Open chat");
		await browser.wait(`location.href === ${JSON.stringify(chat)}`);
		assert.deepEqual(browser.errors, []);
	} finally {
		await page.close(context);
		for (const [name, value] of Object.entries(before))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(home, { recursive: true, force: true });
	}
});
