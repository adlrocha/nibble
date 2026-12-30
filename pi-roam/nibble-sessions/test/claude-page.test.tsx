// roam-test: plugins ./plugin
// What Claude asks, in a real browser: a person sees what they allow, and their choice reaches Claude as they made it.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { RequestId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor } from "@testing-library/dom";
import type { ClaudeAnswered, ClaudeAsked } from "../plugin/claude-contract.ts";
import { AskForm } from "../plugin/claude-page.tsx";

const COLOUR = {
	question: "Which colour?",
	header: "Colour",
	many: false,
	options: [
		{ label: "Red", about: "" },
		{ label: "Blue", about: "As the sea" },
	],
};

function props(input: ClaudeAsked, more: Partial<RequestFormProps<ClaudeAsked, ClaudeAnswered>> = {}) {
	const given: ClaudeAnswered[] = [];
	const form: RequestFormProps<ClaudeAsked, ClaudeAnswered> = {
		request: "request" as RequestId,
		workspace: "workspace" as WorkspaceId,
		place: "Work",
		openSheet: () => {},
		input,
		why: "",
		asker: "Claude",
		mine: undefined,
		progress: { answered: 0, declined: 0, of: 1 },
		compact: false,
		status: "open",
		canAnswer: true,
		pending: false,
		failed: false,
		refreshing: false,
		draft: undefined,
		setDraft: () => {},
		answer: async (value) => {
			given.push(value);
		},
		decline: async () => {},
		...more,
	};
	return { form, given };
}

it("shows a command whole, and passes on yes and no", async () => {
	const page = await componentPage({ as: "owner" });
	const { form, given } = props({ kind: "permission", title: "Tidy up", detail: "rm -r build", questions: [] });
	page.render(<AskForm {...form} />);
	await page.screen.findByText("rm -r build");
	fireEvent.click(page.screen.getByRole("button", { name: "Don't allow" }));
	fireEvent.click(page.screen.getByRole("button", { name: "Allow" }));
	await waitFor(() =>
		assert.deepEqual(
			given.map(({ allow }) => allow),
			[false, true],
		),
	);
});

it("takes no yes to a plan together with what should change", async () => {
	const page = await componentPage({ as: "owner" });
	const { form, given } = props({ kind: "plan", title: "Plan", detail: "Tidy up", questions: [] });
	page.render(<AskForm {...form} />);
	const approve = await page.screen.findByRole("button", { name: "Approve plan" });
	fireEvent.change(page.screen.getByRole("textbox"), { target: { value: "Keep the logs" } });
	fireEvent.click(approve);
	fireEvent.click(page.screen.getByRole("button", { name: "Keep planning" }));
	await waitFor(() => assert.deepEqual(given, [{ allow: false, note: "Keep the logs", answers: [] }]));
});

it("answers a question once something is chosen, with one's own words in place of an option", async () => {
	const page = await componentPage({ as: "owner" });
	const { form, given } = props({ kind: "questions", title: "Which colour?", detail: "", questions: [COLOUR] });
	page.render(<AskForm {...form} />);
	const answer = await page.screen.findByRole("button", { name: "Answer" });
	fireEvent.click(answer);
	assert.equal(given.length, 0, "nothing is chosen yet");
	fireEvent.click(page.screen.getByRole("radio", { name: /Blue/ }));
	fireEvent.click(page.screen.getByRole("button", { name: "Answer" }));
	await waitFor(() => assert.deepEqual(given, [{ allow: true, note: "", answers: ["Blue"] }]));
	fireEvent.change(page.screen.getByRole("textbox", { name: "Your own answer" }), { target: { value: "Green" } });
	fireEvent.click(page.screen.getByRole("button", { name: "Answer" }));
	await waitFor(() => assert.deepEqual(given[1]?.answers, ["Green"]));
});

it("keeps only the choice of an answered question", async () => {
	const page = await componentPage({ as: "owner" });
	const { form } = props(
		{ kind: "questions", title: "Which colour?", detail: "", questions: [COLOUR] },
		{ status: "resolved", canAnswer: false, mine: { allow: true, note: "", answers: ["Blue"] } },
	);
	page.render(<AskForm {...form} />);
	await page.screen.findByText("Blue");
	assert.equal(page.screen.queryByRole("radio"), null);
	assert.equal(page.screen.queryByRole("textbox"), null);
});
