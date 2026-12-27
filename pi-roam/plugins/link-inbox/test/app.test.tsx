// The Link inbox app in a real browser: the capture box saves a link into the list, and a row opens its detail.

import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useState } from "react";
import { InboxApp } from "../app.tsx";
import type { AppMode } from "../route.ts";

/** The app with a route of the test's own (the address is the app host's, not the component's). */
function App() {
	const [mode, setMode] = useState<AppMode>({ kind: "inbox" });
	return (
		<InboxApp root={null} path={[]} focus={null} route={{ value: mode, inner: [], go: setMode, replace: setMode }} />
	);
}

it("saves a link from the capture box and lists it", async () => {
	const page = await componentPage({ as: "owner" });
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
