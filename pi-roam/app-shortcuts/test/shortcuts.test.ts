// roam-test: plugins ./plugin
// The section in the real coding rail, beside an app another plugin adds.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { DESKTOP, type OpenedPage, openPage, owner } from "@earendil-works/pi-roam/v1/testing";
import { ListedApp } from "./fixture-app/plugin.ts";

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const SECTION = "[data-nibble-shortcuts]";
const shortcut = (app: string) => `[data-nibble-shortcut="${app}"]`;

let opened: OpenedPage | undefined;
afterEach(async () => {
	const page = opened;
	opened = undefined;
	await page?.close(context);
});

it("links the listed apps from the top of the rail, Coding first, and opens the one clicked", async () => {
	const page = await openPage(
		{
			plugins: [folder("../plugin/"), folder("./fixture-app/")],
			viewport: DESKTOP,
			as: (server, ctx) => owner(server, ctx),
		},
		context,
	);
	opened = page;
	const { browser } = page;
	await page.open(`/?app=${CodingApp}`);
	await browser.wait(`document.querySelector(${JSON.stringify(shortcut(ListedApp))}) !== null`);
	const names = `[...document.querySelectorAll("[data-nibble-shortcut]")].map((link) => link.textContent)`;
	// Neither Home, nor the apps that say they are not listed (the fixture's, Plugins, the tour).
	assert.deepEqual(await browser.evaluate(names), ["Coding", "Listed app"]);
	const current = `[...document.querySelectorAll('${SECTION} [aria-current="page"]')].map((link) => link.textContent)`;
	assert.deepEqual(await browser.evaluate(current), ["Coding"]);
	const first = `document.querySelector("[data-coding-section]").querySelector("${SECTION}") !== null`;
	assert.equal(await browser.evaluate(first), true);
	await browser.click(shortcut(ListedApp));
	await browser.wait(`document.querySelector("[data-fixture-opened]") !== null`);
	assert.deepEqual(browser.errors, []);
});
