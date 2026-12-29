// A real server's per-person mark and Selection: opening/reading a chat cannot clear its manual unread state.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	MyMarks,
	type PiRoamPrincipal,
	SelectionList,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner as machineOwner, person, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ManuallyUnread, UnreadSessions } from "../plugin/contract.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

let t: TestServer;
let pi: WorkspaceId;
let session: WorkspaceId;
let owner: PiRoamPrincipal;
let other: PiRoamPrincipal;

beforeEach(async () => {
	t = await testServer({ plugins: [ROOT] }, context);
	const machine = await machineOwner(t, context);
	owner = machine;
	await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		pi = await things.pi({}, ctx);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: pi,
				name: "Follow up",
				input: { model: null },
				by: { kind: "person", person: machine.person },
			},
			ctx,
		);
		session = made.workspace;
	}, context);
	other = await person(t, { name: "Ann", in: [pi] }, context);
});

afterEach(() => t?.close(context));

/** Holds the selection as `principal`, with helpers for their own marks and the visible row names. */
async function reading(
	principal: PiRoamPrincipal,
	run: (helpers: {
		readonly shown: (names: readonly string[]) => Promise<unknown>;
		readonly mark: (name: string, value: boolean | number) => Promise<void>;
	}) => Promise<void>,
): Promise<void> {
	await t.host.root(
		async (ctx: Ctx<PiRoamPrincipal>) => {
			const { list } = await ctx.get(SelectionList, {
				screen: "test",
				selection: UnreadSessions.name,
				workspace: pi,
			});
			(await list.watch(ctx)).start(async () => {});
			const marks = await ctx.get(MyMarks, {});
			await run({
				shown: (names) =>
					until(
						list,
						({ rows }) => rows.map(({ name }) => name).join() === names.join(),
						within(`the unread chats ${names.join()}`, ctx),
					),
				mark: async (mark, value) => {
					await marks.set({ workspace: session, row: session, mark, value }, ctx);
				},
			});
		},
		context,
		{ principal },
	);
}

it("stays unread after the ordinary read mark advances, until explicitly marked read", async () => {
	await reading(owner, async ({ shown, mark }) => {
		await shown([]);
		await mark(ManuallyUnread.name, true);
		await shown(["Follow up"]);
		await mark(ReadAt.name, 123);
		await shown(["Follow up"]);
		await mark(ManuallyUnread.name, false);
		await shown([]);
	});
	assert.deepEqual(t.errors, []);
});

it("keeps each person's manual unread state private", async () => {
	await reading(owner, async ({ shown, mark }) => {
		await mark(ManuallyUnread.name, true);
		await shown(["Follow up"]);
		await reading(other, async ({ shown: otherShown }) => {
			await otherShown([]);
		});
		await shown(["Follow up"]);
	});
	assert.deepEqual(t.errors, []);
});
