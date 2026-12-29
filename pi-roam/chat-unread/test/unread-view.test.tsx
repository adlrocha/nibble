// roam-test: plugins plugin
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, MyMarks, NO_TIME, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ReadAt, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { componentOf, useLinks } from "@earendil-works/pi-roam/v1/web";
import { type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { waitFor } from "@testing-library/dom";
import { railActions, UnreadActionHost } from "../plugin/actions.ts";
import { AutoRead } from "../plugin/auto-read.tsx";
import { ManuallyUnread } from "../plugin/contract.ts";
import { unreadPlugin } from "../plugin/plugin.ts";
import { UnreadSection } from "../plugin/unread.tsx";

/** The row token is replaced below, so its model is deliberately inert in this section test. */
const model = {} as RailModel;
const BY = { kind: "plugin", plugin: unreadPlugin.name } as const;

function TestRow({ row }: { readonly row: RailRow }) {
	return <span>{row.name}</span>;
}

function OpenSession({ session }: { readonly session: WorkspaceId }) {
	const links = useLinks();
	return (
		<button
			type="button"
			onClick={() => {
				void links.open({ kind: "workspace", workspace: session });
			}}
		>
			Open chat
		</button>
	);
}

async function mark(
	page: Awaited<ReturnType<typeof componentPage>>,
	session: WorkspaceId,
	value: boolean | number,
	name = ManuallyUnread.name,
) {
	await page.host.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		await marks.set({ workspace: session, row: session, mark: name, value }, ctx);
	}, context);
}

async function makeSession(page: Awaited<ReturnType<typeof componentPage>>): Promise<WorkspaceId> {
	return page.things.makeWorkspace({
		kind: SessionWorkspace.name,
		workspace: page.team,
		name: "Follow up",
		input: { model: null },
		by: BY,
	});
}

function rowFor(session: WorkspaceId, root: WorkspaceId, manuallyUnread = false, automaticallyUnread = false): RailRow {
	return {
		kind: "workspace",
		workspace: session,
		workspaceKind: SessionWorkspace.name,
		name: "Follow up",
		path: [root, session],
		presence: {
			kind: "present",
			touchedAt: NO_TIME,
			attention: "none",
			summary: automaticallyUnread ? { run: "idle", busy: 0, answeredAt: 123, main: ROOT_MAIN } : null,
			marks: {
				...(manuallyUnread ? { [ManuallyUnread.name]: true } : {}),
				...(automaticallyUnread ? { [ReadAt.name]: 1 } : {}),
			},
		},
		access: undefined,
	};
}

it("shows a manually unread chat with the standard dot until it is marked read", async () => {
	const page = await componentPage({
		as: "owner",
		components: [componentOf(RailRowView, TestRow, { replaces: true })],
	});
	const session = await makeSession(page);
	await mark(page, session, true);
	page.render(<UnreadSection root={page.team} model={model} />);
	await page.screen.findByText("Follow up");
	await page.screen.findByRole("img", { name: "Unread" });
	await mark(page, session, false);
	await waitFor(() => assert.ok(page.screen.queryByText("Follow up") === null));
	assert.ok(page.screen.queryByText("Unread") === null);
});

it("clears the manual unread mark when the chat is opened", async () => {
	const page = await componentPage({
		as: "owner",
		components: [componentOf(RailRowView, TestRow, { replaces: true })],
	});
	const session = await makeSession(page);
	await mark(page, session, true);
	page.render(
		<>
			<AutoRead />
			<UnreadSection root={page.team} model={model} />
			<OpenSession session={session} />
		</>,
	);
	await page.screen.findByText("Follow up");
	await page.user.click(await page.screen.findByRole("button", { name: "Open chat" }));
	await waitFor(() => assert.ok(page.screen.queryByText("Follow up") === null));
});

it("lists automatic unread responses and marks them read through the row action", async () => {
	const page = await componentPage({
		as: "owner",
		components: [componentOf(RailRowView, TestRow, { replaces: true })],
	});
	const session = await makeSession(page);
	await page.things.setFacts({
		row: session,
		kind: SessionWorkspace.name,
		summary: { run: "idle", busy: 0, answeredAt: 123, main: ROOT_MAIN },
	});
	await mark(page, session, 1, ReadAt.name);
	page.render(
		<>
			<UnreadActionHost />
			<UnreadSection root={page.team} model={model} />
		</>,
	);
	await page.screen.findByText("Follow up");
	await page.loaded();
	const markUnread = railActions.find((action) => action.id === unreadPlugin.id("mark-unread"));
	const markRead = railActions.find((action) => action.id === unreadPlugin.id("mark-read"));
	assert.ok(markUnread && markRead);
	const row = rowFor(session, page.team, false, true);
	assert.equal(markUnread.appliesTo?.(row), false);
	assert.equal(markRead.appliesTo?.(row), true);
	await markRead.run(row, context, { open: async () => {} });
	await waitFor(() => assert.ok(page.screen.queryByText("Follow up") === null));
});

it("marks a session unread and read through the actual rail actions", async () => {
	const page = await componentPage({
		as: "owner",
		components: [componentOf(RailRowView, TestRow, { replaces: true })],
	});
	const session = await makeSession(page);
	page.render(
		<>
			<UnreadActionHost />
			<UnreadSection root={page.team} model={model} />
		</>,
	);
	await page.loaded();
	const markUnread = railActions.find((action) => action.id === unreadPlugin.id("mark-unread"));
	const markRead = railActions.find((action) => action.id === unreadPlugin.id("mark-read"));
	assert.ok(markUnread && markRead);
	assert.equal(markUnread.appliesTo?.(rowFor(session, page.team)), true);
	await markUnread.run(rowFor(session, page.team), context, { open: async () => {} });
	await page.screen.findByText("Follow up");
	assert.equal(markUnread.appliesTo?.(rowFor(session, page.team, true)), false);
	assert.equal(markRead.appliesTo?.(rowFor(session, page.team, true)), true);
	await markRead.run(rowFor(session, page.team, true), context, { open: async () => {} });
	await waitFor(() => assert.ok(page.screen.queryByText("Follow up") === null));
});

it("offers no unread action when the rail root cannot list the result", async () => {
	const page = await componentPage({
		as: "outsider",
		components: [componentOf(RailRowView, TestRow, { replaces: true })],
	});
	const session = await makeSession(page);
	await page.things.setRole({
		workspace: session,
		party: { kind: "person", person: page.person },
		role: "viewer",
		source: BY,
		by: BY,
	});
	await mark(page, session, true);
	page.render(
		<>
			<UnreadActionHost />
			<UnreadSection root={page.team} model={model} />
		</>,
	);
	await page.loaded();
	assert.ok(page.screen.queryByText("Follow up") === null);
	const markUnread = railActions.find((action) => action.id === unreadPlugin.id("mark-unread"));
	const markRead = railActions.find((action) => action.id === unreadPlugin.id("mark-read"));
	assert.ok(markUnread && markRead);
	assert.equal(markUnread.appliesTo?.(rowFor(session, page.team, true)), false);
	assert.equal(markRead.appliesTo?.(rowFor(session, page.team, true)), true);
});
