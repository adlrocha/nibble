// roam-test: plugins ./plugin ../pi-roam/chat-unread
// The native start form in a real browser: input reaches the controller intact and a refusal stays beside the form.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { ClaudeController } from "../plugin/claude-contract.ts";
import { NewClaudeSession } from "../plugin/claude-new-session.tsx";

it("keeps a native start refusal beside the form", async () => {
	const page = await componentPage({ as: "owner" });
	page.calls.refuse(ClaudeController, "start", new Error("The workspace is not trusted."));
	page.render(<NewClaudeSession root={page.pi} />);
	await page.user.click(await page.screen.findByRole("button", { name: "New Claude session" }));
	await page.user.type(await page.screen.findByRole("textbox", { name: "Project folder" }), "/tmp/project");
	await page.user.type(
		await page.screen.findByRole("textbox", { name: "What should Claude work on?" }),
		"Fix the tests",
	);
	await page.user.click(await page.screen.findByRole("button", { name: "Start Claude session" }));
	await waitFor(() => assert.match(document.querySelector("[data-error-line]")?.textContent ?? "", /not trusted/));
	const called = page.calls.log.find((call) => call.method === "start");
	assert.deepEqual(called?.args, [{ folder: "/tmp/project", prompt: "Fix the tests" }]);
});
