// roam-test: plugins plugin
// The Link inbox app in a real browser: the capture box saves a link into the list, and a row opens its detail.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, epochNow } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, type RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useState } from "react";
import { InboxApp, LinkCard } from "../plugin/app.tsx";
import { Inbox, type LinkId, LinkKind, LinkView } from "../plugin/contract.ts";
import { linkInboxPlugin } from "../plugin/plugin.ts";
import type { AppMode } from "../plugin/route.ts";
import web from "../plugin/web.tsx";

/** The plugin's own page part: the test kit loads it only for tests inside the plugin's folder. */
const PAGE = [{ name: "link-inbox", facet: web }];

/** The action as the coding rail composes it, with the plugin's own page hold mounted by the page. */
function RailArchive({ row }: { readonly row: RailRow }) {
	const rows = useRegistry(CodingRailRows);
	const action = rows?.get(LinkKind.name)?.actions?.[0];
	if (action === undefined || action.appliesTo?.(row) === false) return null;
	return (
		<button type="button" onClick={() => void action.run(row, BACKGROUND_CONTEXT, { open: async () => {} })}>
			Archive from the rail
		</button>
	);
}

/** The app with a route of the test's own (the address is the app host's, not the component's). */
function App() {
	const [mode, setMode] = useState<AppMode>({ kind: "inbox" });
	return (
		<InboxApp root={null} path={[]} focus={null} route={{ value: mode, inner: [], go: setMode, replace: setMode }} />
	);
}

it("saves a link from the capture box and lists it", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	page.render(<App />);
	await page.loaded();
	const field = await page.screen.findByLabelText("Link to a post, article or PDF");
	await page.user.click(field);
	await page.user.type(
		await page.screen.findByLabelText("Link to a post, article or PDF"),
		"https://nonexistent.invalid/post",
	);
	await page.user.click(await page.screen.findByRole("button", { name: "Save link" }));
	// The row shows its URL and, once the fetch fails, its reason (the link is kept).
	await page.screen.findAllByText("https://nonexistent.invalid/post");
	const failures = await page.screen.findAllByText(/Couldn't fetch|took too long|fetch failed/i, undefined, {
		timeout: 20_000,
	});
	if (failures.length === 0) throw new Error("the failed fetch is not shown in the list");
});

it("settles a search without retriggering it", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	page.render(<App />);
	await page.loaded();
	const field = await page.screen.findByPlaceholderText("Search links");
	await page.user.click(field);
	await page.user.type(field, "z");
	await page.screen.findByText("No links match your search.");
	await page.loaded();
	const searches = page.calls.log.filter((call) => call.contract === Inbox.name && call.method === "search");
	assert.equal(searches.length, 1);
});

it("doesn't say it is summarizing once the summary failed", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	const error = "Content saved, but the summary failed: no model";
	page.render(
		<LinkCard
			onOpen={() => {}}
			row={{
				link: "link" as LinkId,
				url: "https://example.com/post",
				createdAt: epochNow(),
				archived: 0,
				fetch: { status: "fetched", title: "A post", error },
				summaries: [],
				thread: [],
			}}
		/>,
	);
	await page.screen.findByText(error);
	assert.equal(page.screen.queryByText("Summarizing…"), null);
});

it("says the links are archived, not missing, once the last open one is", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	const input = { url: "https://nonexistent.invalid/post" };
	const by = { kind: "plugin", plugin: linkInboxPlugin.name } as const;
	await page.things.make({ kind: LinkKind.name, workspace: page.pi, name: "A post", input, by });
	page.render(<App />);
	await page.user.click(await page.screen.findByRole("button", { name: "Archive" }));
	await page.screen.findByText(/^No open links\./);
	assert.equal(page.screen.queryByText("No archived links."), null);
});

it("archives from the rail without deleting the link or its detail", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	const link = await page.things.make({
		kind: LinkKind.name,
		workspace: page.pi,
		name: "A post",
		input: { url: "https://nonexistent.invalid/post", note: "why I saved it" },
		by: { kind: "plugin", plugin: linkInboxPlugin.name },
	});
	const row: RailRow = {
		kind: "thing",
		workspace: page.pi,
		thing: link,
		thingKind: LinkKind.name,
		name: "A post",
		from: null,
		letIn: true,
		shares: true,
		places: true,
		fixed: false,
		kept: false,
		hidden: false,
		path: [page.pi],
	};
	page.render(null);
	await page.loaded();
	page.render(<RailArchive row={row} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Archive from the rail" }));

	page.show(link, LinkView);
	await page.screen.findByRole("button", { name: "Unarchive" });
	await page.screen.findByText("why I saved it");
	assert.ok(await page.things.thing(link));
});
