// Every automatic or manually unread session above Pinned and the ordinary chat tree.
import { Button, SideNavigation } from "@earendil-works/elanor-react";
import type { SelectionRow, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { ErrorLine, useAction, useMessages, useSelection } from "@earendil-works/pi-roam/v1/web";
import { type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { memo, useEffect, useId, useMemo } from "react";
import { holdListableRoot } from "./actions.ts";
import { UnreadSessions } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./unread.module.css";

type UnreadRow = Pick<
	SelectionRow<WorkspaceId>,
	"row" | "kind" | "name" | "parent" | "touchedAt" | "attention" | "summary" | "marks"
>;

/** The reader's complete Unread group, hidden while nothing is unread. */
export function UnreadSection({ root, model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	const label = useId();
	const rows = useSelection(UnreadSessions, { workspace: root, screen: CodingApp });
	const action = useAction();
	useEffect(() => (rows.kind === "ready" ? holdListableRoot(root) : undefined), [root, rows.kind]);
	if (rows.kind === "loading" || rows.kind === "unavailable") return null;
	if (rows.kind === "ready" && rows.rows.length === 0) return null;
	return (
		<SideNavigation.Root aria-labelledby={label} data-nibble-unread={root}>
			<SideNavigation.Group aria-labelledby={label} role="group">
				<SideNavigation.GroupLabel id={label}>{t("unread")}</SideNavigation.GroupLabel>
				{rows.kind === "failed" ? (
					<ErrorLine text={rows.error} />
				) : (
					<SideNavigation.List>
						{rows.rows.map((row) => (
							<UnreadItem key={row.row} model={model} root={root} row={row} />
						))}
						{rows.moreAfter ? (
							<SideNavigation.Item>
								<Button hierarchy="tertiary" onClick={() => action.run(rows.more)} pending={action.pending}>
									{t("more")}
								</Button>
							</SideNavigation.Item>
						) : null}
					</SideNavigation.List>
				)}
				<ErrorLine text={action.error} />
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}

/** A normal coding row with the standard unread dot pinned at its right edge. */
const UnreadItem = memo(function UnreadItem({
	row,
	root,
	model,
}: {
	readonly row: UnreadRow;
	readonly root: WorkspaceId;
	readonly model: RailModel;
}) {
	const railRow = useMemo(() => railRowOf(row, root), [row, root]);
	return (
		<SideNavigation.Item data-nibble-unread-item={row.row}>
			<div className={styles.row}>
				<RailRowView model={model} row={railRow} />
				<SessionMark status="unread" />
			</div>
		</SideNavigation.Item>
	);
});

/** A Selection row as the coding rail's public row model. */
export function railRowOf(row: UnreadRow, root: WorkspaceId): RailRow {
	const { touchedAt, attention, summary, marks } = row;
	return {
		kind: "workspace",
		workspace: row.row,
		workspaceKind: row.kind,
		name: row.name,
		path: row.parent === root ? [root, row.row] : [root, row.parent, row.row],
		presence: { kind: "present", touchedAt, attention, summary, marks },
		access: undefined,
	};
}
