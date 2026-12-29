// The two chat-row actions and their shared persistent mark write.
import { type Context, type Host, MyMarks, type PiRoamPrincipal, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ChatBubbleIcon, TaskAltIcon, useHost } from "@earendil-works/pi-roam/v1/web";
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

/** Sets the reader's own mark; `false` is the fallback and removes the stored row. */
async function setUnread(row: RailRow, value: boolean, ctx: Context): Promise<void> {
	if (!isSession(row) || actionHost === undefined) return;
	await actionHost.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		await marks.set({ workspace: row.workspace, row: row.workspace, mark: ManuallyUnread.name, value }, ctx);
	}, ctx);
}

/** Mark unread on an ordinary session row; Mark read on one carrying the manual mark. */
export const railActions: readonly RailAction[] = [
	{
		id: unreadPlugin.id("mark-unread"),
		title: messages.message("markUnread"),
		icon: ChatBubbleIcon,
		order: 70,
		appliesTo: (row) => actionHost !== undefined && isSession(row) && canListUnread(row) && !isManuallyUnread(row),
		run: (row, ctx) => setUnread(row, true, ctx),
	},
	{
		id: unreadPlugin.id("mark-read"),
		title: messages.message("markRead"),
		icon: TaskAltIcon,
		order: 70,
		appliesTo: (row) => actionHost !== undefined && isManuallyUnread(row),
		run: (row, ctx) => setUnread(row, false, ctx),
	},
];
