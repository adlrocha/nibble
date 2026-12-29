// A Pi-like conversation over the native session's read-only transcript. Follow-ups resume only ended sessions;
// active replies and permission decisions deliberately move to the official attached TUI.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	TerminalIcon,
	type ThingViewProps,
	useAction,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import {
	ClaudeConversationView,
	type ClaudeMessage,
	type ClaudeSessionKind,
	ClaudeTerminalView,
} from "./claude-contract.ts";
import { mergeTranscriptPages } from "./claude-message-utils.ts";
import { messages } from "./claude-messages.ts";
import styles from "./claude-view.module.css";

export function ClaudeConversation({ workspace, thing, held }: ThingViewProps<typeof ClaudeSessionKind, ["record"]>) {
	const { record } = held.data;
	const read = held.can.read;
	const write = held.can.write;
	const action = useAction(held);
	const transcriptAction = useAction(held);
	const transcriptRun = transcriptAction.run;
	const transcriptOverlap = transcriptAction.overlap;
	const links = useLinks();
	const { t } = useMessages(messages);
	const [older, setOlder] = useState<Static<typeof ClaudeMessage>[]>([]);
	const [latest, setLatest] = useState<Static<typeof ClaudeMessage>[]>([]);
	const [nextBefore, setNextBefore] = useState<number | undefined>();
	const [draft, setDraft] = useState("");

	useEffect(() => {
		let current = true;
		const requestedRevision = record.revision;
		if (read === undefined) return;
		void transcriptOverlap((ctx) => read.transcript({}, ctx)).then((page) => {
			if (!current || requestedRevision !== record.revision || page.kind !== "done") return;
			setLatest(page.value.messages);
			setNextBefore((currentBefore) => currentBefore ?? page.value.nextBefore);
		});
		return () => {
			current = false;
		};
	}, [transcriptOverlap, read, record]);

	const loadOlder = async () => {
		if (read === undefined || nextBefore === undefined) return;
		const page = await transcriptRun((ctx) => read.transcript({ before: nextBefore }, ctx));
		if (page.kind !== "done") return;
		setOlder((current) => [...page.value.messages, ...current]);
		setNextBefore(page.value.nextBefore);
	};

	const resume = async () => {
		if (write === undefined || !draft.trim()) return;
		const prompt = draft.trim();
		const result = await action.run((ctx) => write.resume({ prompt }, ctx));
		if (result.kind === "done") {
			setDraft("");
			setOlder([]);
			setNextBefore(undefined);
		}
	};

	const active = record.state === "working" || record.state === "blocked";
	const shown = mergeTranscriptPages(older, latest);
	const canResume = write !== undefined && ["done", "failed", "stopped"].includes(record.state);
	return (
		<Stack className={styles.page} gap="small">
			<div className={styles.header}>
				<Stack gap="xSmall">
					<Text>{t(stateLabel(record.state))}</Text>
					<Text className={styles.location}>{record.cwd}</Text>
				</Stack>
				<div className={styles.actions}>
					{active && write !== undefined && (
						<Button pending={action.pending} onClick={() => action.run((ctx) => write.stop(ctx))}>
							{t("stop")}
						</Button>
					)}
					<Button
						iconStart={<TerminalIcon />}
						onClick={() =>
							links.open({ kind: "thing", workspace, thing }, { kind: "view", view: ClaudeTerminalView })
						}
					>
						{t("openTerminal")}
					</Button>
				</div>
			</div>
			{nextBefore !== undefined && (
				<Button pending={transcriptAction.pending} onClick={loadOlder}>
					{t("loadOlder")}
				</Button>
			)}
			<div className={styles.messages} aria-live="polite">
				{shown.length === 0 && <Text>{t("noMessages")}</Text>}
				{shown.map((message) => (
					<Message key={message.id} message={message} />
				))}
			</div>
			{canResume ? (
				<form
					className={styles.composer}
					onSubmit={(event) => {
						event.preventDefault();
						void resume();
					}}
				>
					<TextArea
						aria-label={t("prompt")}
						placeholder={t("prompt")}
						value={draft}
						rows={3}
						onChange={(event) => setDraft(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
								event.preventDefault();
								void resume();
							}
						}}
					/>
					<Button hierarchy="primary" pending={action.pending} disabled={!draft.trim()} type="submit">
						{t("resume")}
					</Button>
				</form>
			) : (
				<Text className={styles.notice}>{t(record.state === "blocked" ? "permissionReply" : "activeReply")}</Text>
			)}
			<ErrorLine text={action.error ?? transcriptAction.error} />
		</Stack>
	);
}

function Message({ message }: { readonly message: Static<typeof ClaudeMessage> }) {
	return (
		<article className={styles.message} data-role={message.role}>
			{message.tool && <div className={styles.toolName}>{message.tool}</div>}
			{message.role === "assistant" ? (
				<Markdown text={message.text} />
			) : message.role === "tool" ? (
				<pre className={styles.toolOutput}>{message.text}</pre>
			) : (
				message.text
			)}
		</article>
	);
}

export function stateLabel(state: string): "working" | "blocked" | "done" | "failed" | "stopped" | "unknown" {
	return ["working", "blocked", "done", "failed", "stopped"].includes(state)
		? (state as "working" | "blocked" | "done" | "failed" | "stopped")
		: "unknown";
}

export const CONVERSATION_VIEW = {
	id: ClaudeConversationView,
	title: messages.message("conversation"),
	area: "main",
	component: ClaudeConversation,
	read: ["record"],
} as const;
