// Native Claude rows in Coding: their live roster state and an explicit route to the official terminal.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SmartToyIcon, useThing } from "@earendil-works/pi-roam/v1/web";
import type { CodingRailRow, RailAction, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { ARCHIVE_CLAUDE } from "./claude-archive.tsx";
import { type ClaudeSessionId, ClaudeSessionKind, ClaudeTerminalView } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

function ClaudeMark({ row }: { readonly row: RailRow }) {
	return row.kind === "thing" ? (
		<ClaudeThingMark thing={row.thing as ClaudeSessionId} workspace={row.workspace} />
	) : null;
}

function ClaudeThingMark({ workspace, thing }: { readonly workspace: WorkspaceId; readonly thing: ClaudeSessionId }) {
	const hold = useThing(ClaudeSessionKind, workspace, thing, ["record"]);
	if (hold.kind !== "ready") return null;
	const state = hold.held.data.record.state;
	return state === "working" || state === "failed" ? <SessionMark status={state} /> : null;
}

export const CLAUDE_ROWS: CodingRailRow = {
	kind: ClaudeSessionKind.name,
	icon: () => <SmartToyIcon />,
	mark: ClaudeMark,
	actions: [
		ARCHIVE_CLAUDE,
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
