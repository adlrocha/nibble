// roam-test: plugins plugin
// The button and its list in a real browser, over records the server reads from disk.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { within } from "@testing-library/dom";
import { SubscriptionsButton } from "../plugin/subscriptions.tsx";
import web from "../plugin/web.tsx";
import { writeNothing, writeUsual } from "./records.node.ts";

const FACETS = [{ name: "subscriptions", facet: web }];
const rowOf = (id: string) => within(document.querySelector<HTMLElement>(`[data-subscription="${id}"]`)!);

it("counts the plans used up, and lists what is left of each", async () => {
	await writeUsual();
	const page = await componentPage({ as: "owner", facets: FACETS });
	page.render(<SubscriptionsButton />);
	// Claude's window was used up too, but has reset since.
	await page.user.click(await page.screen.findByRole("button", { name: "Subscriptions · 1 used up" }));
	await page.screen.findByRole("heading", { name: "Z.ai Pro" });
	rowOf("zai").getByText(/^58% used, resets in 2h/);
	rowOf("zai").getByText(/^95% used, resets in 2d 1h/);
	rowOf("zai").getByText("Checked 1h 0m ago");
	assert.equal(
		rowOf("zai").getByRole("meter", { name: "Z.ai, Session (5-hour)" }).getAttribute("aria-valuenow"),
		"58",
	);
	rowOf("claude").getByText("has reset since the last check");
	assert.equal(rowOf("claude").queryByRole("meter"), null);
	rowOf("grok").getByText("Sign-in expired. Start Grok to refresh it.");
});

it("draws nothing for anyone but the owner", async () => {
	await writeUsual();
	const page = await componentPage({ as: "participant", facets: FACETS });
	page.render(<SubscriptionsButton />);
	await page.loaded();
	assert.equal(page.screen.queryByRole("button"), null);
});

it("draws nothing where Omarchy keeps no records", async () => {
	await writeNothing();
	const page = await componentPage({ as: "owner", facets: FACETS });
	page.render(<SubscriptionsButton />);
	await page.loaded();
	assert.equal(page.screen.queryByRole("button"), null);
});
