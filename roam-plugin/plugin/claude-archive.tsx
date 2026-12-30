// Non-destructive Claude archive: remove only the Pi wrapper, and restore it from the persistent archive record.
import { Button, SideNavigation } from "@earendil-works/elanor-react";
import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useHeld, useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { CodingRailSection, RailAction, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useId } from "react";
import { ClaudeController, ClaudeSessionKind } from "./claude-contract.ts";
import { claudeHost } from "./claude-host.ts";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

function isClaude(row: RailRow): boolean {
	return row.kind === "thing" && row.thingKind === ClaudeSessionKind.name;
}

/** Removes only the Pi wrapper; the archived record and native Claude session remain. */
async function archive(row: RailRow, ctx: Context): Promise<void> {
	const host = claudeHost();
	if (!isClaude(row) || host === undefined || row.kind !== "thing") return;
	await host.root(async (ctx) => {
		const held = await ctx.get(ClaudeSessionKind.contract, { workspace: row.workspace, thing: row.thing });
		try {
			await held.archive!(ctx);
		} finally {
			held.release();
		}
	}, ctx);
}

export const ARCHIVE_CLAUDE: RailAction = {
	id: nibblePlugin.id("archive-claude"),
	title: messages.message("archive"),
	order: 80,
	appliesTo: (row) => claudeHost() !== undefined && isClaude(row),
	run: archive,
};

/** Archived Claude sessions, above Coding's own Archive. */
export function ClaudeArchiveSection({ root }: { readonly root: WorkspaceId }) {
	const hold = useHeld(ClaudeController, {}, ["archived"]);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const links = useLinks();
	const { t } = useMessages(messages);
	const label = useId();
	if (hold.kind !== "ready" || hold.held.data.archived.length === 0) return null;
	return (
		<SideNavigation.Root aria-labelledby={label}>
			<SideNavigation.Group aria-labelledby={label} role="group">
				<SideNavigation.GroupLabel id={label}>{t("archived")}</SideNavigation.GroupLabel>
				<SideNavigation.List>
					{hold.held.data.archived.map((session) => (
						<SideNavigation.Item key={session.sessionId}>
							<Button
								hierarchy="tertiary"
								pending={action.pending}
								onClick={async () => {
									const result = await action.run((ctx) =>
										hold.held.plain.restore({ sessionId: session.sessionId }, ctx),
									);
									if (result.kind === "done")
										links.open({ kind: "thing", workspace: root, thing: result.value });
								}}
							>
								{t("restore")} {session.name}
							</Button>
						</SideNavigation.Item>
					))}
				</SideNavigation.List>
				<ErrorLine text={action.error} />
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}

export const CLAUDE_ARCHIVE_SECTION: CodingRailSection = {
	slot: "body",
	part: nibblePlugin.id("claude-archive"),
	order: 80,
	component: ClaudeArchiveSection,
};
