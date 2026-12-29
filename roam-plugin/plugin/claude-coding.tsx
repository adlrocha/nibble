// Native Claude rows in Coding: their live roster state and an explicit route to the official terminal.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SmartToyIcon, useMessages, useThing } from "@earendil-works/pi-roam/v1/web";
import type { CodingRailRow, RailAction, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { type ClaudeSessionId, ClaudeSessionKind, ClaudeTerminalView } from "./claude-contract.ts";
import { stateLabel } from "./claude-conversation.tsx";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

function ClaudeMark({ row }: { readonly row: RailRow }) {
	return row.kind === "thing" ? (
		<ClaudeThingMark thing={row.thing as ClaudeSessionId} workspace={row.workspace} />
	) : null;
}

function ClaudeThingMark({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: ClaudeSessionId }) {
	const { t } = useMessages(messages);
	const hold = useThing(ClaudeSessionKind, workspace, thing, ["record"]);
	if (hold.kind !== "ready") return null;
	return <span data-claude-state={hold.held.data.record.state}>{t(stateLabel(hold.held.data.record.state))}</span>;
}

export const CLAUDE_ROWS: CodingRailRow = {
	kind: ClaudeSessionKind.name,
	icon: () => <SmartToyIcon />,
	mark: ClaudeMark,
	actions: [
		{
			id: nibblePlugin.id("open-claude-terminal"),
			title: messages.message("openTerminal"),
			order: 70,
			appliesTo: (row) => row.kind === "thing" && row.thingKind === ClaudeSessionKind.name,
			run: async (row, _ctx, links) => {
				if (row.kind !== "thing") return;
				links.open(
					{ kind: "thing", workspace: row.workspace, thing: row.thing },
					{ kind: "view", view: ClaudeTerminalView },
				);
			},
		} satisfies RailAction,
	],
};
