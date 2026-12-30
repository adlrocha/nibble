// New native Claude session from Coding's rail. The folder and first prompt are explicit because starting Claude is an
// action on the host, not a passive navigation step.
import { Button, Input, Stack, TextArea } from "@earendil-works/elanor-react";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { Held } from "@earendil-works/pi-roam/v1/web";
import {
	AddIcon,
	ErrorLine,
	SheetFrame,
	useAction,
	useHeld,
	useLinks,
	useMessages,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { ClaudeController } from "./claude-contract.ts";
import { ClaudeActionHost } from "./claude-host.ts";
import { messages } from "./claude-messages.ts";
import styles from "./claude-view.module.css";
import { nibblePlugin } from "./plugin.ts";

const NO_READ = [] as const;

export function NewClaudeSession({ root }: { readonly root: WorkspaceId }) {
	const hold = useHeld(ClaudeController, {}, NO_READ);
	const sheet = useSheet();
	const { t } = useMessages(messages);
	if (hold.kind !== "ready") return null;
	return (
		<>
			<ClaudeActionHost />
			<Button hierarchy="tertiary" iconStart={<AddIcon />} onClick={() => sheet.open("nibble-new-claude")}>
				{t("newSession")}
			</Button>
			{sheet.isOpen("nibble-new-claude") && (
				<SheetFrame title={t("newSession")} onClose={sheet.close}>
					<StartForm workspace={root} held={hold.held} close={sheet.close} />
				</SheetFrame>
			)}
		</>
	);
}

function StartForm({
	workspace,
	held,
	close,
}: {
	readonly workspace: WorkspaceId;
	readonly held: Held<typeof ClaudeController, readonly []>;
	readonly close: () => void;
}) {
	const action = useAction(held);
	const links = useLinks();
	const { t } = useMessages(messages);
	const [name, setName] = useState("");
	const [folder, setFolder] = useState("");
	const [prompt, setPrompt] = useState("");
	const start = async () => {
		const answer = await action.run((ctx) =>
			held.plain.start(
				{ folder: folder.trim(), prompt: prompt.trim(), ...(name.trim() ? { name: name.trim() } : {}) },
				ctx,
			),
		);
		if (answer.kind !== "done") return;
		links.open({ kind: "thing", workspace, thing: answer.value });
		close();
	};
	return (
		<Stack gap="small">
			<label className={styles.field} htmlFor="claude-name">
				{t("name")}
				<Input
					id="claude-name"
					aria-label={t("name")}
					value={name}
					onChange={(event) => setName(event.currentTarget.value)}
				/>
			</label>
			<label className={styles.field} htmlFor="claude-folder">
				{t("folder")}
				<Input
					id="claude-folder"
					aria-label={t("folder")}
					placeholder="/home/you/workspace/project"
					value={folder}
					onChange={(event) => setFolder(event.currentTarget.value)}
				/>
			</label>
			<label className={styles.field} htmlFor="claude-prompt">
				{t("prompt")}
				<TextArea
					id="claude-prompt"
					aria-label={t("prompt")}
					value={prompt}
					rows={8}
					onChange={(event) => setPrompt(event.currentTarget.value)}
				/>
			</label>
			<Button
				hierarchy="primary"
				pending={action.pending}
				disabled={!folder.trim() || !prompt.trim()}
				onClick={start}
			>
				{t("start")}
			</Button>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

export const NEW_CLAUDE_SECTION = {
	slot: "header",
	part: nibblePlugin.id("new-claude"),
	order: 3,
	component: NewClaudeSession,
} as const;
