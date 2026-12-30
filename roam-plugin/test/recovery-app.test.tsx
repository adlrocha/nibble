// roam-test: plugins ./plugin ../pi-roam/chat-unread
// The global history app in a real browser: its search interface stays usable when the catalog fails.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { NibbleSessionsAppView } from "../plugin/recovery-app.tsx";
import { NibbleCatalog } from "../plugin/recovery-contract.ts";

const NO_ROUTE = { value: undefined, inner: [], go: () => {}, replace: () => {} };

it("keeps a catalog failure beside the session search interface", async () => {
	const page = await componentPage({ as: "owner" });
	page.calls.refuse(NibbleCatalog, "search", new Error("nibble unavailable"));
	page.render(<NibbleSessionsAppView root={null} path={[]} focus={null} route={NO_ROUTE} />);
	await page.screen.findByRole("textbox", { name: "Search sessions" });
	await page.screen.findByText("Choose a session to inspect it.");
	await waitFor(() =>
		assert.match(document.querySelector("[data-error-line]")?.textContent ?? "", /nibble unavailable/),
	);
	assert.ok(page.calls.log.some((call) => call.method === "search"));
});
