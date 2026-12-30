// A Pi-like conversation over the native session's read-only transcript. Follow-ups resume only ended sessions;
// active replies and permission decisions deliberately move to the official attached TUI.

import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { isChordError, MyMarks, type Static } from "@earendil-works/pi-roam/v1";
import { ReadAt } from "@earendil-works/pi-roam/v1/sessions";
import {
	ErrorLine,
	messageOf,
	TerminalIcon,
	type ThingViewProps,
	useAction,
	useHeld,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import {
	ClaudeConversationView,
	type ClaudeMessage,
	type ClaudeSessionKind,
	ClaudeTerminalView,
} from "./claude-contract.ts";
import { mergeTranscriptPages, prependOlderMessages, preserveEvictedMessages } from "./claude-message-utils.ts";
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
	const [nextBeforeId, setNextBeforeId] = useState<string | undefined>();
	const [branch, setBranch] = useState("");
	const latestRef = useRef(latest);
	const branchRef = useRef(branch);
	const [draft, setDraft] = useState("");
	const marksHold = useHeld(MyMarks, {}, []);
	const marks = marksHold.kind === "ready" ? marksHold.held.plain : undefined;
	const readAction = useAction(marks);

	useEffect(() => {
		let current = true;
		const requestedRevision = record.revision;
		if (read === undefined) return;
		void transcriptOverlap((ctx) => read.transcript({}, ctx)).then((page) => {
			if (!current || requestedRevision !== record.revision || page.kind !== "done") return;
			const next = page.value;
			const branchChanged = branchRef.current !== "" && next.branch !== branchRef.current;
			setOlder((currentOlder) =>
				branchChanged ? [] : preserveEvictedMessages(currentOlder, latestRef.current, next.messages),
			);
			setLatest(next.messages);
			latestRef.current = next.messages;
			setBranch(next.branch);
			branchRef.current = next.branch;
			setNextBeforeId((currentBefore) => (branchChanged ? next.nextBeforeId : (currentBefore ?? next.nextBeforeId)));
		});
		return () => {
			current = false;
		};
	}, [transcriptOverlap, read, record]);

	useEffect(() => {
		const readAt = Math.max(record.answeredAt, record.activityAt);
		if (marks === undefined) return;
		void readAction.overlap(async (ctx) => {
			if (readAt > 0)
				try {
					await marks.set({ workspace, row: thing, mark: ReadAt.name, value: readAt }, ctx);
				} catch (error) {
					if (!(isChordError(error, "invalid") && messageOf(error)?.key === "markBelow")) throw error;
				}
			await marks.set({ workspace, row: thing, mark: "nibble.unread.manually-unread", value: false }, ctx);
		});
	}, [readAction.overlap, marks, record.answeredAt, record.activityAt, thing, workspace]);

	const loadOlder = async () => {
		if (read === undefined || nextBeforeId === undefined) return;
		const requestedBranch = branchRef.current;
		const requestedCursor = nextBeforeId;
		const page = await transcriptRun((ctx) => read.transcript({ beforeId: requestedCursor }, ctx));
		if (page.kind !== "done" || page.value.branch !== requestedBranch || branchRef.current !== requestedBranch)
			return;
		setOlder((current) => prependOlderMessages(current, latestRef.current, page.value.messages));
		setNextBeforeId(page.value.nextBeforeId);
	};

	const resume = async () => {
		if (write === undefined || !draft.trim()) return;
		const prompt = draft.trim();
		const result = await action.run((ctx) => write.resume({ prompt }, ctx));
		if (result.kind === "done") {
			setDraft("");
			setOlder([]);
			setNextBeforeId(undefined);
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
					{write !== undefined && (
						<Button pending={action.pending} onClick={() => action.run((ctx) => write.archive(ctx))}>
							{t("archive")}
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
			{nextBeforeId !== undefined && (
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
			<ErrorLine text={action.error ?? transcriptAction.error ?? readAction.error} />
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
