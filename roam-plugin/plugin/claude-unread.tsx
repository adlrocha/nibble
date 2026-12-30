// Claude unread behavior using Pi's standard read-at mark and nibble.unread's manual mark. Native unread behavior is
// unchanged; this section is the external sessions' counterpart.
import { Button, SideNavigation } from "@earendil-works/elanor-react";
import {
	type Context,
	isChordError,
	MyMarks,
	type SelectionRow,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ReadAt } from "@earendil-works/pi-roam/v1/sessions";
import {
	ChatBubbleIcon,
	ErrorLine,
	messageOf,
	TaskAltIcon,
	useAction,
	useMessages,
	useSelection,
} from "@earendil-works/pi-roam/v1/web";
import { type RailAction, type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { useEffect, useId } from "react";
import { ClaudeSessionKind, ClaudeUnreadSessions } from "./claude-contract.ts";
import { claudeHost } from "./claude-host.ts";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

const MANUAL_UNREAD = "nibble.unread.manually-unread";
const unreadThings = new Map<ThingId, { readAt?: number; answeredAt: number; activityAt: number }>();

function isClaude(row: RailRow): boolean {
	return row.kind === "thing" && row.thingKind === ClaudeSessionKind.name;
}

function isUnread(row: RailRow): boolean {
	return row.kind === "thing" && unreadThings.has(row.thing);
}

async function markUnread(row: RailRow, ctx: Context): Promise<void> {
	const host = claudeHost();
	if (!isClaude(row) || host === undefined || row.kind !== "thing") return;
	await host.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		await marks.set({ workspace: row.workspace, row: row.thing, mark: MANUAL_UNREAD, value: true }, ctx);
	}, ctx);
}

async function markRead(row: RailRow, ctx: Context): Promise<void> {
	const host = claudeHost();
	if (!isClaude(row) || host === undefined || row.kind !== "thing") return;
	const facts = unreadThings.get(row.thing);
	const readAt = Math.max(facts?.answeredAt ?? 0, facts?.activityAt ?? 0);
	await host.root(async (ctx) => {
		const marks = await ctx.get(MyMarks, {});
		if (readAt > 0)
			try {
				await marks.set({ workspace: row.workspace, row: row.thing, mark: ReadAt.name, value: readAt }, ctx);
			} catch (error) {
				if (!(isChordError(error, "invalid") && messageOf(error)?.key === "markBelow")) throw error;
			}
		await marks.set({ workspace: row.workspace, row: row.thing, mark: MANUAL_UNREAD, value: false }, ctx);
	}, ctx);
}

export const MARK_CLAUDE_UNREAD: RailAction = {
	id: nibblePlugin.id("mark-claude-unread"),
	title: messages.message("markUnread"),
	icon: ChatBubbleIcon,
	order: 72,
	appliesTo: (row) => claudeHost() !== undefined && isClaude(row) && !isUnread(row),
	run: markUnread,
};

export const MARK_CLAUDE_READ: RailAction = {
	id: nibblePlugin.id("mark-claude-read"),
	title: messages.message("markRead"),
	icon: TaskAltIcon,
	order: 72,
	appliesTo: (row) => claudeHost() !== undefined && isClaude(row) && isUnread(row),
	run: markRead,
};

export function ClaudeUnreadSection({ root, model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const rows = useSelection(ClaudeUnreadSessions, { workspace: root, screen: CodingApp });
	const action = useAction();
	const { t } = useMessages(messages);
	const label = useId();
	useEffect(() => {
		if (rows.kind !== "ready") return;
		unreadThings.clear();
		for (const row of rows.rows) {
			const readAt = row.marks[ReadAt.name];
			unreadThings.set(row.row as ThingId, {
				...(typeof readAt === "number" ? { readAt } : {}),
				answeredAt: typeof row.summary?.answeredAt === "number" ? row.summary.answeredAt : 0,
				activityAt: row.touchedAt,
			});
		}
	}, [rows]);
	if (rows.kind === "loading" || rows.kind === "unavailable") return null;
	if (rows.kind === "ready" && rows.rows.length === 0) return null;
	return (
		<SideNavigation.Root aria-labelledby={label} data-claude-unread={root}>
			<SideNavigation.Group aria-labelledby={label} role="group">
				<SideNavigation.GroupLabel id={label}>{t("unread")}</SideNavigation.GroupLabel>
				{rows.kind === "failed" ? (
					<ErrorLine text={rows.error} />
				) : (
					<SideNavigation.List>
						{rows.rows.map((row) => (
							<SideNavigation.Item key={row.row} data-claude-unread-item={row.row}>
								<RailRowView model={model} row={thingRow(row, root)} />
								<SessionMark status="unread" />
							</SideNavigation.Item>
						))}
						{rows.moreAfter && (
							<SideNavigation.Item>
								<Button hierarchy="tertiary" onClick={() => action.run(rows.more)} pending={action.pending}>
									{t("more")}
								</Button>
							</SideNavigation.Item>
						)}
					</SideNavigation.List>
				)}
				<ErrorLine text={action.error} />
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}

export const CLAUDE_UNREAD_SECTION = {
	slot: "body",
	part: nibblePlugin.id("claude-unread"),
	order: 8,
	component: ClaudeUnreadSection,
} as const;

function thingRow(row: SelectionRow, root: WorkspaceId): RailRow {
	return {
		kind: "thing",
		workspace: row.parent as WorkspaceId,
		thing: row.row as ThingId,
		thingKind: row.kind,
		name: row.name,
		from: null,
		letIn: true,
		shares: false,
		places: false,
		fixed: true,
		kept: false,
		hidden: false,
		path: row.parent === root ? [root] : [root, row.parent as WorkspaceId],
	};
}
