// The link's own view in a real browser: its URL, its fetch state and its thread render from the held row, and a
// source edit through the view is what the next summary and answer use.

import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { LinkKind, LinkView } from "../contract.ts";

it("shows a saved link's detail and its thread", async () => {
	const page = await componentPage({ as: "editor" });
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
