// Nibble's ranked session history, with a bounded preview and explicit native recovery.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Input, Stack, Text } from "@earendil-works/elanor-react";
import type { Static, WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	ErrorLine,
	type Held,
	SearchIcon,
	useAction,
	useHeld,
	useLinks,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { messages } from "./claude-messages.ts";
import { NibbleCatalog, type NibbleSession, type SessionAgent, type SessionPreview } from "./recovery-contract.ts";
import styles from "./recovery-view.module.css";
import { clock, dayOf, projectOf, titleOf } from "./recovery-words.ts";

const NO_READ = [] as const;
const AGENTS: readonly (SessionAgent | "all")[] = ["all", "pi", "omp", "claude", "roam"];
type Preview = Static<typeof SessionPreview>;

export function NibbleSessionsAppView(_props: AppProps) {
	const hold = useHeld(NibbleCatalog, {}, NO_READ);
	if (hold.kind !== "ready") return null;
	return <SessionBrowser held={hold.held} />;
}

function SessionBrowser({ held }: { readonly held: Held<typeof NibbleCatalog, readonly []> }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const searchAction = useAction(held);
	const previewAction = useAction(held);
	const recoveryAction = useAction(held);
	const search = searchAction.overlap;
	const preview = previewAction.overlap;
	const [query, setQuery] = useState("");
	const [agent, setAgent] = useState<SessionAgent | "all">("all");
	const [sessions, setSessions] = useState<readonly NibbleSession[]>([]);
	const [selectedId, setSelectedId] = useState<string>();
	const [previewValue, setPreviewValue] = useState<Preview>();
	/** What a recovery of this page left out, by session: shown whenever that session is read. */
	const [leftOut, setLeftOut] = useState<Readonly<Record<string, readonly string[]>>>({});

	useEffect(() => {
		let current = true;
		const timer = setTimeout(() => {
			void search((ctx) => held.plain.search({ query, limit: 200 }, ctx)).then((answer) => {
				if (!current || answer.kind !== "done") return;
				setSessions(answer.value);
				setSelectedId((selected) =>
					answer.value.some((session) => session.sessionId === selected) ? selected : undefined,
				);
			});
		}, 250);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [held.plain, query, search]);

	const filtered = useMemo(
		() => (agent === "all" ? sessions : sessions.filter((session) => session.agent === agent)),
		[agent, sessions],
	);
	const selected = sessions.find((session) => session.sessionId === selectedId);
	const warnings = (selectedId === undefined ? undefined : leftOut[selectedId]) ?? [];

	useEffect(() => {
		setPreviewValue(undefined);
		if (selectedId === undefined) return;
		let current = true;
		void preview((ctx) => held.plain.preview({ sessionId: selectedId }, ctx)).then((answer) => {
			if (current && answer.kind === "done") setPreviewValue(answer.value);
		});
		return () => {
			current = false;
		};
	}, [held.plain, preview, selectedId]);

	/** What is read now; nothing once the app is left. */
	const reading = useRef<string>(undefined);
	useEffect(() => {
		reading.current = selectedId;
		return () => {
			reading.current = undefined;
		};
	}, [selectedId]);
	const open = (workspace: WorkspaceId) => links.open({ kind: "workspace", workspace });
	const recover = async (sessionId: string) => {
		const answer = await recoveryAction.run((ctx) => held.plain.recover({ sessionId }, ctx));
		if (answer.kind !== "done") return;
		const { session: chat, warnings: missing } = answer.value;
		setSessions((now) => now.map((one) => (one.sessionId === sessionId ? { ...one, chat } : one)));
		// Also none: an earlier recovery, whose chat was deleted, may have left something out.
		setLeftOut((now) => ({ ...now, [sessionId]: missing }));
		// What was left out is said before the chat takes this view's place. Somebody who went on to another session stays
		// there; this one's button opens the chat.
		if (missing.length === 0 && reading.current === sessionId) open(chat);
	};
	// Search results come best first, so only the plain history is told apart by day.
	const isByDay = query.trim() === "";

	return (
		<div className={styles.app} data-reading={selected === undefined ? undefined : ""}>
			<header className={styles.header}>
				<Heading level={1}>{t("appTitle")}</Heading>
				<form
					className={styles.search}
					onSubmit={(event) => {
						event.preventDefault();
						setQuery((current) => current.trim());
					}}
				>
					<Input
						aria-label={t("searchSessions")}
						placeholder={t("searchPlaceholder")}
						value={query}
						onChange={(event) => setQuery(event.currentTarget.value)}
					/>
					<Button type="submit" iconStart={<SearchIcon />} pending={searchAction.pending}>
						{t("search")}
					</Button>
				</form>
				<fieldset className={styles.filters} aria-label={t("allAgents")}>
					{AGENTS.map((choice) => (
						<Button
							key={choice}
							hierarchy={agent === choice ? "primary" : "tertiary"}
							aria-pressed={agent === choice}
							onClick={() => setAgent(choice)}
						>
							{choice === "all" ? t("allAgents") : t("agentName", choice)}
						</Button>
					))}
				</fieldset>
				<ErrorLine text={searchAction.error} />
			</header>
			<div className={styles.browser}>
				<section className={styles.results} aria-label={t("appTitle")}>
					{filtered.map((session, at) => {
						const day = dayOf(session.updatedAt, t);
						const before = filtered[at - 1];
						const isNewDay = isByDay && (before === undefined || dayOf(before.updatedAt, t) !== day);
						return (
							<Fragment key={`${session.agent}:${session.sessionId}`}>
								{isNewDay && <h2 className={styles.day}>{day}</h2>}
								<button
									type="button"
									className={styles.result}
									data-has-chat={session.chat === null ? undefined : ""}
									data-selected={session.sessionId === selectedId}
									aria-pressed={session.sessionId === selectedId}
									onClick={() => {
										setSelectedId(session.sessionId);
									}}
								>
									<span className={styles.resultTitle}>{titleOf(session) || t("untitled")}</span>
									<span className={styles.resultMeta}>
										<span
											className={styles.resultPlace}
											title={session.hostWorkspace ?? session.workspace ?? ""}
										>
											{[t("agentName", session.agent), projectOf(session)].filter(Boolean).join(" · ")}
										</span>
										<time dateTime={session.updatedAt ?? undefined}>
											{clock(session.updatedAt, !isByDay)}
										</time>
									</span>
								</button>
							</Fragment>
						);
					})}
					{filtered.length === 0 && !searchAction.pending && <Text>{t("noSessions")}</Text>}
				</section>
				<section className={styles.preview} aria-label={t("transcriptPreview")}>
					{selected === undefined ? (
						<Text className={styles.meta}>{t("noSelection")}</Text>
					) : (
						<>
							<div className={styles.previewHeader}>
								<div className={styles.back}>
									<Button hierarchy="tertiary" onClick={() => setSelectedId(undefined)}>
										{t("backToList")}
									</Button>
								</div>
								<div className={styles.previewTitle}>
									<Heading level={2}>{titleOf(selected) || t("untitled")}</Heading>
									<Button
										hierarchy="primary"
										pending={recoveryAction.pending}
										onClick={() =>
											selected.chat === null ? void recover(selected.sessionId) : open(selected.chat)
										}
									>
										{t(selected.chat === null ? "recover" : "openChat")}
									</Button>
								</div>
								<Text className={styles.meta}>
									{[
										t("agentName", selected.agent),
										selected.hostWorkspace ?? selected.workspace,
										clock(selected.updatedAt, true),
									]
										.filter(Boolean)
										.join(" · ")}
								</Text>
								<ErrorLine text={recoveryAction.error} />
								{warnings.length > 0 && (
									<div className={styles.recovered}>
										<Text>{t("recovered")}</Text>
										{warnings.map((warning) => (
											<Text className={styles.meta} key={warning}>
												{warning}
											</Text>
										))}
									</div>
								)}
							</div>
							<div className={styles.reading}>
								{selected.summary !== "" && (
									<Stack className={styles.summary} gap="xSmall">
										<Text className={styles.sectionTitle}>{t("sessionSummary")}</Text>
										<Markdown text={selected.summary} />
									</Stack>
								)}
								<ErrorLine text={previewAction.error} />
								{previewValue?.truncated && <Text className={styles.meta}>{t("olderMessages")}</Text>}
								{previewValue === undefined && previewAction.pending && <Text>{t("loadingPreview")}</Text>}
								{previewValue?.messages.map((message, index) => (
									<PreviewLine key={`${message.role}:${index}`} {...message} />
								))}
								{previewValue?.messages.length === 0 && <Text>{t("noPreview")}</Text>}
							</div>
						</>
					)}
				</section>
			</div>
		</div>
	);
}

/** One message; what the agent did in between is folded, so the conversation reads as one. */
function PreviewLine({ role, text, steps }: Preview["messages"][number]) {
	const { t } = useMessages(messages);
	if (steps !== undefined)
		return (
			<details className={styles.tool}>
				<summary>{t("steps", steps)}</summary>
				<pre>{text}</pre>
			</details>
		);
	return (
		<article className={styles.message} data-role={role}>
			{role === "assistant" ? <Markdown text={text} /> : text.trim()}
		</article>
	);
}
