// The inbox settings' part: which model summarizes and answers (none: the Session defaults' model), and the summary
// prompt (empty: the built-in one). Model picks write at once; the prompt saves on its button and bumps its version.

import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { PI_WORKSPACE } from "@earendil-works/pi-roam/v1";
import { RowList, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ModelPicker, useSessionModels } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { DEFAULT_PROMPT, type InboxSettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";

export const SETTINGS_READ = ["settings"] as const;

export function InboxSettingsPart({
	held,
	readOnly,
}: ThingSettingsProps<typeof InboxSettingsKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const settings = held.data.settings;
	const edit = held.can.edit;
	const action = useAction(held);
	const models = useSessionModels(PI_WORKSPACE, "new");
	const [prompt, setPrompt] = useState<string | undefined>(undefined);
	return (
		<Stack gap="medium">
			<RowList>
				<ModelPicker
					models={models.kind === "ready" ? models.rows : undefined}
					value={settings.model}
					onChange={
						edit === undefined || readOnly
							? undefined
							: (choice) => void action.run((ctx) => edit.setModel({ model: choice }, ctx))
					}
					onNone={
						edit === undefined || readOnly
							? undefined
							: () => void action.run((ctx) => edit.setModel({ model: null }, ctx))
					}
					variant="rows"
				/>
			</RowList>
			{models.kind === "ready" && models.rows.length === 0 && settings.model === null && <Text>{t("noModel")}</Text>}
			<Stack gap="small">
				<Text>{t("promptLabel")}</Text>
				<TextArea
					value={prompt ?? settings.prompt}
					onValueChange={(next: string) => setPrompt(next)}
					placeholder={DEFAULT_PROMPT}
					rows={8}
					disabled={edit === undefined || readOnly}
					data-link-inbox-prompt
				/>
				<Button
					hierarchy="secondary"
					disabled={edit === undefined || readOnly || prompt === undefined}
					pending={action.pending}
					onClick={() =>
						void action.run(async (ctx) => {
							if (edit !== undefined && prompt !== undefined) await edit.setPrompt({ prompt }, ctx);
							setPrompt(undefined);
						})
					}
					data-link-inbox-save-prompt
				>
					{t("saveSettings")}
				</Button>
			</Stack>
		</Stack>
	);
}
