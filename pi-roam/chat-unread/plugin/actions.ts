// The two chat-row actions and their shared persistent mark writes.
import {
	type Context,
	type Host,
	isChordError,
	MyMarks,
	type PiRoamPrincipal,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ReadAt, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ChatBubbleIcon, messageOf, TaskAltIcon, useHost } from "@earendil-works/pi-roam/v1/web";
import type { RailAction, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect } from "react";
import { ManuallyUnread } from "./contract.ts";
import { messages } from "./messages.ts";
import { unreadPlugin } from "./plugin.ts";

// Rail actions are declarations, not components. The page hold gives their calls this page's host and principal.
let actionHost: Host<PiRoamPrincipal> | undefined;
const listableRoots = new Map<WorkspaceId, number>();

/** Holds an Unread selection's root while it is ready; counts repeated rails at the same root. */
export function holdListableRoot(root: WorkspaceId): () => void {
	listableRoots.set(root, (listableRoots.get(root) ?? 0) + 1);
	return () => {
		const count = listableRoots.get(root) ?? 0;
		if (count <= 1) listableRoots.delete(root);
		else listableRoots.set(root, count - 1);
	};
}

/** A successful write must have a visible Unread section, including for guests at an inert root. */
function canListUnread(row: RailRow): boolean {
	return row.kind === "workspace" && [...listableRoots.keys()].some((root) => row.path.includes(root));
}

/** Holds the page host for the row actions, and releases it before this page facet unloads. */
export function UnreadActionHost() {
	const host = useHost<PiRoamPrincipal>();
	useEffect(() => {
		actionHost = host;
		return () => {
			if (actionHost === host) actionHost = undefined;
		};
	}, [host]);
	return null;
}

function isSession(row: RailRow): boolean {
	return row.kind === "workspace" && row.workspaceKind === SessionWorkspace.name && row.presence.kind === "present";
}

/** Whether a row carries the reader's explicit unread mark. */
export function isManuallyUnread(row: RailRow): boolean {
	return (
		row.kind === "workspace" &&
		row.workspaceKind === SessionWorkspace.name &&
		row.presence.kind === "present" &&
		row.presence.marks[ManuallyUnread.name] === true
	);
}

/** The newest answer's time when it is beyond the reader's automatic read mark. */
function automaticAnsweredAt(row: RailRow): number | undefined {
	if (row.kind !== "workspace" || row.workspaceKind !== SessionWorkspace.name || row.presence.kind !== "present")
		return undefined;
	const read = row.presence.marks[ReadAt.name];
	const answered = row.presence.summary?.answeredAt;
	return typeof read === "number" && typeof answered === "number" && read < answered ? answered : undefined;
}

/** Whether either the automatic response state or the manual marker makes this row unread. */
function isUnread(row: RailRow): boolean {
	return isManuallyUnread(row) || automaticAnsweredAt(row) !== undefined;
}

/** Adds the reader's manual marker to an already-read session. */
async function setUnread(row: RailRow, ctx: Context): Promise<void> {
	if (!isSession(row) || actionHost === undefined) return;
	await actionHost.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		await marks.set({ workspace: row.workspace, row: row.workspace, mark: ManuallyUnread.name, value: true }, ctx);
	}, ctx);
}

/** Advances the automatic read mark and removes the manual one, leaving newer reads from other tabs intact. */
async function setRead(row: RailRow, ctx: Context): Promise<void> {
	if (!isSession(row) || actionHost === undefined) return;
	const answeredAt = automaticAnsweredAt(row);
	await actionHost.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		if (answeredAt !== undefined)
			try {
				await marks.set(
					{ workspace: row.workspace, row: row.workspace, mark: ReadAt.name, value: answeredAt },
					ctx,
				);
			} catch (error) {
				// Another tab or device has already read further, so this read is done too.
				if (!(isChordError(error, "invalid") && messageOf(error)?.key === "markBelow")) throw error;
			}
		await marks.set({ workspace: row.workspace, row: row.workspace, mark: ManuallyUnread.name, value: false }, ctx);
	}, ctx);
}

/** Mark unread on a read session; Mark read on an automatically or manually unread one. */
export const railActions: readonly RailAction[] = [
	{
		id: unreadPlugin.id("mark-unread"),
		title: messages.message("markUnread"),
		icon: ChatBubbleIcon,
		order: 70,
		appliesTo: (row) => actionHost !== undefined && isSession(row) && canListUnread(row) && !isUnread(row),
		run: (row, ctx) => setUnread(row, ctx),
	},
	{
		id: unreadPlugin.id("mark-read"),
		title: messages.message("markRead"),
		icon: TaskAltIcon,
		order: 70,
		appliesTo: (row) => actionHost !== undefined && isUnread(row),
		run: (row, ctx) => setRead(row, ctx),
	},
];
