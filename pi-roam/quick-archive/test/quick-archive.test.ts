// roam-test: plugins ./plugin
// The icon on the real rail's rows, in the whole app: the built-in row's markup it depends on is Pi Roam's own here.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, MyMarks, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	type PagePerson,
	Place,
	person,
	TEST_PLACES,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { quickArchivePlugin } from "../plugin/plugin.ts";

const PLUGIN = fileURLToPath(new URL("../plugin/", import.meta.url));
const BY = { kind: "plugin", plugin: quickArchivePlugin.name } as const;

type World = {
	readonly page: OpenedPage;
	readonly team: WorkspaceId;
	readonly session: WorkspaceId;
	readonly other: WorkspaceId;
	archived(workspace: WorkspaceId): Promise<boolean | undefined>;
};

let opened: OpenedPage | undefined;
afterEach(async () => {
	const page = opened;
	opened = undefined;
	await page?.close(context);
});

/** Team with two sessions, in the coding app of its owner or of a Viewer there. */
async function world(as: "owner" | "viewer" = "owner"): Promise<World> {
	let made: { readonly team: WorkspaceId; readonly session: WorkspaceId; readonly other: WorkspaceId } | undefined;
	const page = await openPage(
		{
			plugins: [TEST_PLACES, PLUGIN],
			viewport: DESKTOP,
			as: async (server, ctx): Promise<PagePerson> => {
				const store = await thingsStore(server.host, ctx);
				const make = (kind: string, workspace: WorkspaceId, name: string, input: object) =>
					store.makeWorkspace({ kind: kind as typeof Place.name, workspace, name, input, by: BY }, ctx);
				const team = await make(Place.name, store.pi, "Team", {});
				const session = await make(SessionWorkspace.name, team, "Old chat", { model: null });
				const other = await make(SessionWorkspace.name, team, "Kept chat", { model: null });
				made = { team, session, other };
				return as === "owner"
					? owner(server, ctx)
					: person(server, { name: "Ann", in: [team], role: "viewer" }, ctx);
			},
		},
		context,
	);
	opened = page;
	assert.ok(made);
	return {
		page,
		...made,
		archived: async (workspace) => {
			const answer = page.server.host.root(
				async (ctx) => (await ctx.get(Things, {})).archivedOf({ workspaces: [workspace] }, ctx),
				context,
			);
			return (await answer)[0]?.archived;
		},
	};
}

const rowOf = (workspace: WorkspaceId) => `[data-coding-row="${workspace}"]`;
const iconOf = (workspace: WorkspaceId) => `[data-nibble-quick-archive="${workspace}"]`;
const moreOf = (workspace: WorkspaceId) => `:has(> ${rowOf(workspace)}) [data-coding-more]`;
const exists = (selector: string) => `document.querySelector(${JSON.stringify(selector)}) !== null`;
const visible = (selector: string) =>
	`document.querySelector(${JSON.stringify(selector)})?.checkVisibility({ visibilityProperty: true, opacityProperty: true })`;

/** Opens workspace `at` in the coding app and waits for `row` in the rail. */
async function open({ page }: World, at: WorkspaceId, row: WorkspaceId): Promise<void> {
	await page.open(`/at/w/${at}?app=${CodingApp}`);
	await page.browser.wait(exists(rowOf(row)));
	await page.browser.settled(rowOf(row));
}

async function hover({ page }: World, selector: string): Promise<void> {
	const { x, y, width, height } = await page.browser.box(selector);
	await page.browser.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + width / 2, y: y + height / 2 });
}

/** The row's ⋯ menu is open with its items in, so what the reader may do there is known. */
async function openMenu(at: World, workspace: WorkspaceId): Promise<void> {
	await hover(at, rowOf(workspace));
	await at.page.browser.click(moreOf(workspace));
	await at.page.browser.wait(exists('[data-coding-menu] [data-coding-action="pi.coding.settings"]'));
}

it("archives the hovered session from an icon left of ⋯, without opening it", async () => {
	const at = await world();
	const { browser } = at.page;
	await open(at, at.team, at.session);
	assert.equal(await browser.evaluate(exists("[data-nibble-quick-archive]")), false, "no icon before a hover");
	await hover(at, rowOf(at.session));
	await browser.wait(visible(iconOf(at.session)));
	const [icon, more] = [await browser.box(iconOf(at.session)), await browser.box(moreOf(at.session))];
	assert.ok(icon.x + icon.width <= more.x + 1, "left of ⋯");
	assert.ok(Math.abs(icon.y - more.y) <= 1, "on its line");
	const before = await browser.evaluate<string>("location.pathname");
	await browser.click(iconOf(at.session));
	await browser.wait(`!(${exists(rowOf(at.session))})`);
	assert.equal(await browser.evaluate("location.pathname"), before);
	assert.equal(await at.archived(at.session), true);
	assert.equal(await at.archived(at.other), false);
	assert.deepEqual(browser.errors, []);
});

it("archives a pinned session, and leaves it for its parent while it is open", async () => {
	const at = await world();
	const { browser } = at.page;
	await at.page.server.host.root(
		async (ctx) => {
			const marks = await ctx.get(MyMarks, {});
			await marks.set({ workspace: at.session, row: at.session, mark: "pi.coding.pinned", value: true }, ctx);
		},
		context,
		{ principal: at.page.as },
	);
	const pinned = `[data-coding-pinned] ${rowOf(at.session)}`;
	await at.page.open(`/at/w/${at.session}?app=${CodingApp}`);
	await browser.wait(exists(pinned));
	await browser.wait(`location.pathname.includes("${at.session}") && !location.pathname.startsWith("/at/")`);
	await browser.settled(pinned);
	await hover(at, pinned);
	await browser.click(iconOf(at.session));
	await browser.wait(`!(${exists(rowOf(at.session))}) && !location.pathname.includes("${at.session}")`);
	assert.ok((await browser.evaluate<string>("location.pathname")).includes(at.team));
	assert.equal(await at.archived(at.session), true);
	assert.deepEqual(browser.errors, []);
});

it("is reached by Tab from the row, before ⋯, and hands the focus on once it archived", async () => {
	const at = await world();
	const { browser } = at.page;
	await open(at, at.team, at.session);
	await browser.evaluate(`document.querySelector(${JSON.stringify(rowOf(at.session))}).focus()`);
	await browser.wait(exists(iconOf(at.session)));
	const tab = async (modifiers = 0) => {
		for (const type of ["keyDown", "keyUp"])
			await browser.call("Input.dispatchKeyEvent", {
				type,
				key: "Tab",
				code: "Tab",
				windowsVirtualKeyCode: 9,
				modifiers,
			});
	};
	const focused = (selector: string) =>
		browser.evaluate(`document.activeElement?.matches(${JSON.stringify(selector)})`);
	await tab();
	assert.equal(await focused(iconOf(at.session)), true);
	await tab();
	assert.equal(await focused("[data-coding-more]"), true);
	const shift = 8;
	await tab(shift);
	assert.equal(await focused(iconOf(at.session)), true);
	await browser.enter();
	await browser.wait(`!(${exists(rowOf(at.session))})`);
	await browser.settled(rowOf(at.other));
	assert.equal(await focused(rowOf(at.other)), true, "the next row has the focus");
	assert.equal(await at.archived(at.session), true);
	assert.deepEqual(browser.errors, []);
});

it("shows no icon on a place, which holds sessions of its own", async () => {
	const at = await world();
	await open(at, at.team, at.team);
	await openMenu(at, at.team);
	assert.equal(await at.page.browser.evaluate(exists('[data-coding-action="pi.coding.archive"]')), true);
	assert.equal(await at.page.browser.evaluate(exists("[data-nibble-quick-archive]")), false);
	assert.deepEqual(at.page.browser.errors, []);
});

it("shows no icon to a reader who may not archive the session", async () => {
	const at = await world("viewer");
	await open(at, at.team, at.session);
	await openMenu(at, at.session);
	assert.equal(await at.page.browser.evaluate(exists('[data-coding-action="pi.coding.archive"]')), false);
	assert.equal(await at.page.browser.evaluate(exists("[data-nibble-quick-archive]")), false);
	assert.deepEqual(at.page.browser.errors, []);
});
