// roam-test: plugins plugin
// The link's own view in a real browser: its URL, its fetch state and its thread render from the held row, and a
// source edit through the view is what the next summary and answer use.

import assert from "node:assert/strict";
import { it } from "node:test";
import { SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { LinkKind, LinkView } from "../plugin/contract.ts";
import { ModelOverride } from "../plugin/detail.tsx";
import web from "../plugin/web.tsx";

/** The plugin's own page part: the test kit loads it only for tests inside the plugin's folder. */
const PAGE = [{ name: "link-inbox", facet: web }];

it("shows a saved link's detail and its thread", async () => {
	const page = await componentPage({ as: "editor", facets: PAGE });
	const link = await page.make(LinkKind, {
		name: "A post",
		input: { url: "https://nonexistent.invalid/post", note: "why I saved it" },
	});
	page.show(link, LinkView);
	await page.screen.findByText("Dig deeper");
	await page.screen.findByText("why I saved it");
	// The fetch fails (an unresolvable host): the reason shows, and the link stays.
	const failures = await page.screen.findAllByText(/Couldn't fetch|took too long|fetch failed/i, undefined, {
		timeout: 20_000,
	});
	if (failures.length === 0) throw new Error("the failed fetch is not shown");
});

it("says why the models are unavailable instead of loading forever", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	page.render(
		<ModelOverride
			models={{ kind: "unavailable", why: "models unavailable" }}
			value={null}
			onChange={() => {}}
			onNone={() => {}}
		/>,
	);
	await page.screen.findByText("models unavailable", undefined, { timeout: 1_000 });
	assert.equal(document.querySelector('[data-providers-picker="loading"]'), null);
});

it("shows a model lookup failure instead of loading forever", async () => {
	const page = await componentPage({ as: "owner", facets: PAGE });
	page.calls.refuseHolds(SessionModels, "model lookup failed");
	const link = await page.make(LinkKind, { input: { url: "https://nonexistent.invalid/post" } });
	page.show(link, LinkView);
	await page.screen.findByText("model lookup failed", undefined, { timeout: 1_000 });
	assert.equal(document.querySelector('[data-providers-picker="loading"]'), null);
});
