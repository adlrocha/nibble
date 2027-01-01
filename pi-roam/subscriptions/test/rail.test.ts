// roam-test: plugins ./plugin
// The button in the whole app: under Search in the real rail, and from a phone's drawer, where the list is a sheet over
// it. Only the real rail has the header, the drawer and the address Back goes through.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { DESKTOP, type OpenedPage, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { writeUsual } from "./records.node.ts";

const PLUGIN = fileURLToPath(new URL("../plugin/", import.meta.url));
const BUTTON = "[data-subscriptions-button]";
const ZAI = '[data-subscription="zai"]';
const shown = (selector: string) =>
	`document.querySelector(${JSON.stringify(selector)})?.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === true`;

let opened: OpenedPage | undefined;
afterEach(async () => {
	await opened?.close(context);
	opened = undefined;
});

async function openApp(viewport: typeof PHONE): Promise<OpenedPage> {
	await writeUsual();
	opened = await openPage({ plugins: [PLUGIN], viewport, as: owner }, context);
	await opened.open(`/?app=${CodingApp}`);
	return opened;
}

it("opens the list beside the rail, from right below Search", async () => {
	const page = await openApp(DESKTOP);
	const { browser } = page;
	await browser.wait(shown(BUTTON));
	await browser.settled(BUTTON);
	const [search, button] = [await browser.box("[data-command-menu-button]"), await browser.box(BUTTON)];
	assert.ok(button.y >= search.y + search.height, "below Search");
	assert.ok(Math.abs(button.x - search.x) <= 1, "in line with it");
	await browser.click(BUTTON);
	await browser.wait(shown(ZAI));
	await browser.settled(ZAI);
	assert.deepEqual(browser.errors, []);
});

it("opens the list as a sheet from a phone's drawer, and Back closes it", async () => {
	const page = await openApp(PHONE);
	const { browser } = page;
	await browser.wait(shown("[data-coding-rail-open]"));
	await browser.click("[data-coding-rail-open]");
	await browser.wait(shown(BUTTON));
	await browser.settled(BUTTON);
	await browser.click(BUTTON);
	await browser.wait(shown(ZAI));
	await browser.settled(ZAI);
	const { x, width } = await browser.box(ZAI);
	assert.ok(x >= 0 && x + width <= PHONE.width, "fits the phone");
	await browser.evaluate("history.back()");
	await browser.wait(`!(${shown(ZAI)})`);
	assert.deepEqual(browser.errors, []);
});
