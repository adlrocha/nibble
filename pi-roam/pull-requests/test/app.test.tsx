// roam-test: plugins plugin
// The Pull requests app in a real browser: the list, and a pull request reviewed line by line.
import assert from "node:assert/strict";
import { it } from "node:test";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { HomeTile } from "@earendil-works/pi-roam/v1/web/home";
import { waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { PullsAppView } from "../plugin/app.tsx";
import { type PullKey, Pulls } from "../plugin/contract.ts";
import { PullsTile } from "../plugin/home-tile.tsx";
import web from "../plugin/web.tsx";
import { failWith, ghRuns, hold, push, script } from "./app.node.ts";

const PAGE = [{ name: "pulls", facet: web }];

/** The owner's page, its server over the scripted vert and nibble. */
async function scripted(failure?: string): Promise<ComponentPage> {
	await script();
	if (failure !== undefined) await failWith(failure);
	return componentPage({ as: "owner", facets: PAGE });
}

/** The app with a route of the test's own (the address is the app host's, not the component's). */
function App() {
	const [open, setOpen] = useState<PullKey | null>(null);
	return (
		<PullsAppView
			focus={null}
			path={[]}
			root={null}
			route={{ value: open, inner: [], go: setOpen, replace: setOpen }}
		/>
	);
}

async function openPull(): Promise<ComponentPage> {
	const page = await scripted();
	page.render(<App />);
	await page.user.click(await page.screen.findByRole("button", { name: /Change 7/ }));
	await page.screen.findByRole("heading", { name: "Change 7" });
	await page.loaded();
	return page;
}

/** The section of file `path` as it is now: a push that changes the commit draws a new one. */
const fileOf = (path: string) => within(document.querySelector<HTMLElement>(`[data-file="${path}"]`)!);

/** Waits until file `path` shows `text` among its lines, or no longer does. Colors split a line in parts. */
const shows = (path: string, text: string, isShown = true) =>
	waitFor(() => {
		const section = document.querySelector(`[data-file="${path}"]`);
		assert.equal(section?.textContent?.includes(text), isShown, `${path}: ${text}`);
	});

it("sorts pull requests by what they need, the quiet ones folded until somebody looks for one", async () => {
	const page = await scripted();
	page.render(<App />);
	const ready = within(await page.screen.findByRole("region", { name: "Ready for you" }));
	await ready.findByText("Change 7");
	const blocked = within(await page.screen.findByRole("region", { name: "Not ready yet" }));
	await blocked.findByText("Broken");
	await blocked.findByText("Fails: lint");
	await page.screen.findByText("The 3 touched last, of 120. The others are on GitHub.");
	await page.screen.findByText("1 pull request untouched for 30 days");
	assert.ok(!(await page.screen.findByText("Forgotten")).checkVisibility());
	await page.user.type(await page.screen.findByRole("textbox", { name: /Filter/ }), "forg");
	await waitFor(() => assert.ok(page.screen.getByText("Forgotten").checkVisibility()));
	assert.equal(page.screen.queryByText("Change 7"), null);
});

it("explains the ones that are ready from the list, and says how much each leaves to settle", async () => {
	const page = await scripted();
	page.render(<App />);
	const ready = within(await page.screen.findByRole("region", { name: "Ready for you" }));
	await page.user.click(await ready.findByRole("button", { name: "Explain it" }));
	await ready.findByText("3 points to settle", {}, { timeout: 10_000 });
	assert.equal(page.calls.log.filter(({ method }) => method === "explain").length, 1, "the one that is ready");
});

it("shows why a repository has no answer, beside its name", async () => {
	const page = await scripted("vert: not signed in to GitHub");
	page.render(<App />);
	const repository = within(await page.screen.findByRole("region", { name: "acme/app" }));
	await repository.findByText(/not signed in to GitHub/);
});

it("settles points with a request or as fine, and merges after saying what is still open", async () => {
	const page = await openPull();
	const needs = within(await page.screen.findByRole("region", { name: "What needs you" }));
	await page.user.click(await needs.findByRole("button", { name: "Explain" }));
	const point = (kind: string) => within(document.querySelector<HTMLElement>(`[data-point="${kind}"]`)!);
	await needs.findByText("To look at");
	await page.user.click(await point("concern").findByRole("button", { name: "Ask for a fix" }));
	const words = await point("concern").findByRole("textbox", { name: "Your comment" });
	assert.match((words as HTMLTextAreaElement).value, /Who reads it\?/);
	await page.user.click(await point("concern").findByRole("button", { name: "Save comment" }));
	await waitFor(() => assert.equal(document.querySelector('[data-point="concern"]'), null));
	await page.screen.findByText("On the whole pull request · Draft");
	await page.user.click(await point("tension").findByRole("button", { name: "Fine" }));
	await waitFor(() => assert.equal(document.querySelector('[data-point="tension"]'), null));
	await needs.findByText("2 settled");

	await page.user.click(await page.screen.findByRole("button", { name: "Merge" }));
	const asking = within(await page.screen.findByRole("region", { name: "Merge" }));
	await asking.findByText("1 point to settle");
	await asking.findByText("1 unsent comment");
	assert.deepEqual(await ghRuns(), [], "the first press only asks");
	await page.user.click(await asking.findByRole("button", { name: "Merge anyway" }));
	await page.screen.findByText("Merged");
	assert.match((await ghRuns()).at(-1) ?? "", /^pr merge 7 .*--match-head-commit a{40}$/);
	assert.equal(page.screen.queryByRole("button", { name: "Merge" }), null);
});

it("comments on lines, keeps the comment beside them after a push, and sends it to a chat", async () => {
	const page = await openPull();
	await shows("src/a.ts", "const two = 2;");
	const [, added] = await fileOf("src/a.ts").findAllByRole("button", { name: "Comment on line 2" });
	await page.user.click(added!);
	await page.user.type(await fileOf("src/a.ts").findByRole("textbox", { name: "Your comment" }), "Why two?");
	await page.user.click(await fileOf("src/a.ts").findByRole("button", { name: "Save comment" }));
	await shows("src/a.ts", "Line 2 · Draft");

	await push();
	await page.user.click(await page.screen.findByRole("button", { name: "Refresh" }));
	await shows("src/a.ts", "// Numbers.");
	const card = (await fileOf("src/a.ts").findByText("Why two?")).closest("[data-comment]");
	assert.ok(card?.parentElement?.previousElementSibling?.textContent?.includes("const two = 2;"));
	await shows("src/a.ts", "These lines changed since", false);

	await page.user.click(await page.screen.findByRole("button", { name: "Send 1 comment to the agent" }));
	await page.screen.findByRole("button", { name: "Open review chat" });
	await shows("src/a.ts", "Line 2 · Sent");
	assert.equal(page.screen.queryByRole("button", { name: /^Send/ }), null);
});

it("keeps a comment saved while a slow refresh was under way", async () => {
	const page = await openPull();
	await shows("src/a.ts", "const two = 2;");
	await hold(true);
	const refresh = await page.screen.findByRole("button", { name: "Refresh" });
	await page.user.click(refresh);
	const [line] = await fileOf("src/a.ts").findAllByRole("button", { name: "Comment on line 1" });
	await page.user.click(line!);
	await page.user.type(await fileOf("src/a.ts").findByRole("textbox", { name: "Your comment" }), "Keep me");
	await page.user.click(await fileOf("src/a.ts").findByRole("button", { name: "Save comment" }));
	await shows("src/a.ts", "Keep me");
	assert.ok((refresh as HTMLButtonElement).disabled, "the refresh still runs");
	await hold(false);
	await waitFor(() => assert.ok(!(refresh as HTMLButtonElement).disabled));
	await shows("src/a.ts", "Keep me");
	await page.screen.findByRole("button", { name: "Send 1 comment to the agent" });
});

it("closes a viewed file, and shows it again only once a push changed it", async () => {
	const page = await openPull();
	// From the last one: closing it moves nothing above.
	for (const path of ["src/b.ts", "src/a.ts"]) {
		await shows(path, "const three = 3;");
		await page.user.click(await fileOf(path).findByRole("button", { name: "Viewed" }));
		await shows(path, "const three = 3;", false);
	}
	await page.screen.findByText("2 of 2 viewed");
	await push();
	await page.user.click(await page.screen.findByRole("button", { name: "Refresh" }));
	await page.screen.findByText("1 of 2 viewed");
	await shows("src/a.ts", "// Numbers.");
	await shows("src/b.ts", "const one = 1;", false);
});

it("explains only when asked, and leads from a point to its code", async () => {
	const page = await openPull();
	assert.equal(page.calls.log.filter(({ method }) => method === "explain").length, 0);
	await page.user.click(await fileOf("src/a.ts").findByRole("button", { name: "Show or hide src/a.ts" }));
	await shows("src/a.ts", "const three = 3;", false);
	await page.user.click(await page.screen.findByRole("button", { name: "Explain" }));
	await page.screen.findByText("Corrects two.");
	await page.screen.findByText("read by →");
	await page.user.click(await page.screen.findByRole("button", { name: "two, changed" }));
	await shows("src/a.ts", "const three = 3;");
});

it("tells Home how many wait for the owner, and opens the app even without the number", async () => {
	const page = await scripted();
	const tiles: HomeTile[] = [];
	const held = page.calls.hold(Pulls, "count");
	page.render(
		<PullsTile
			onTile={(tile) => {
				if (tile !== null) tiles.push(tile);
			}}
		/>,
	);
	await held.made;
	assert.equal(tiles.at(-1)?.title, "Pull requests");
	assert.match(tiles.at(-1)?.path ?? "", /nibble\.pulls/);
	held.release();
	await waitFor(() => assert.equal(tiles.at(-1)?.title, "Pull requests (1)"));
});
