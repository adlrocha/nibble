// Nibble's ranked session history, with a bounded preview and explicit native recovery.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Container, Heading, Input, Stack, Text } from "@earendil-works/elanor-react";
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
import { useEffect, useMemo, useState } from "react";
import { messages } from "./claude-messages.ts";
import { NibbleCatalog, type NibbleSession, type SessionAgent, type SessionPreview } from "./recovery-contract.ts";
import styles from "./recovery-view.module.css";

const NO_READ = [] as const;
const AGENTS: readonly (SessionAgent | "all")[] = ["all", "pi", "omp", "claude", "roam"];
type Preview = Static<typeof SessionPreview>;
type Recovered = { readonly session: WorkspaceId; readonly entries: number; readonly warnings: readonly string[] };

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
	const [recovered, setRecovered] = useState<Recovered>();

	useEffect(() => {
		let current = true;
		const timer = setTimeout(() => {
			void search((ctx) => held.plain.search({ query, limit: 200 }, ctx)).then((answer) => {
				if (!current || answer.kind !== "done") return;
				setSessions(answer.value);
				setSelectedId((selected) =>
					answer.value.some((session) => session.sessionId === selected) ? selected : undefined,
				);
				setRecovered(undefined);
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

	const recover = async () => {
		if (selectedId === undefined) return;
		setRecovered(undefined);
		const answer = await recoveryAction.run((ctx) => held.plain.recover({ sessionId: selectedId }, ctx));
		if (answer.kind === "done") setRecovered(answer.value);
	};

	return (
		<Container>
			<Stack className={styles.app} gap="medium">
				<Stack gap="xSmall">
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
								{choice === "all" ? t("allAgents") : choice}
							</Button>
						))}
					</fieldset>
				</Stack>
				<ErrorLine text={searchAction.error} />
				<div className={styles.browser}>
					<section className={styles.results} aria-label={t("appTitle")}>
						{filtered.map((session) => (
							<button
								type="button"
								key={`${session.agent}:${session.sessionId}`}
								className={styles.result}
								data-selected={session.sessionId === selectedId}
								aria-pressed={session.sessionId === selectedId}
								onClick={() => {
									setSelectedId(session.sessionId);
									setRecovered(undefined);
								}}
							>
								<span className={styles.resultMeta}>
									<strong>{session.agent}</strong>
									<time>
										{session.updatedAt === null ? "—" : new Date(session.updatedAt).toLocaleString()}
									</time>
								</span>
								<span className={styles.resultTitle}>{session.title || session.sessionId}</span>
								<span className={styles.resultRepo}>{session.workspace ?? "—"}</span>
							</button>
						))}
						{filtered.length === 0 && !searchAction.pending && <Text>{t("noSessions")}</Text>}
					</section>
					<Stack className={styles.preview} gap="small">
						{selected === undefined ? (
							<Text>{t("noSelection")}</Text>
						) : (
							<>
								<Stack gap="xSmall">
									<Heading level={2}>{selected.title || selected.sessionId}</Heading>
									<Text className={styles.meta}>
										{selected.agent} · {selected.workspace ?? "—"}
									</Text>
								</Stack>
								<Stack gap="xSmall">
									<Text className={styles.sectionTitle}>{t("sessionSummary")}</Text>
									<Text>{selected.summary || t("noSummary")}</Text>
								</Stack>
								<Text className={styles.sectionTitle}>{t("transcriptPreview")}</Text>
								<ErrorLine text={previewAction.error} />
								{previewValue?.truncated && <Text className={styles.meta}>{t("olderMessages")}</Text>}
								<div className={styles.messages}>
									{previewValue === undefined && previewAction.pending && <Text>{t("loadingPreview")}</Text>}
									{previewValue?.messages.map((message, index) => (
										<article
											key={`${message.role}:${index}`}
											className={styles.message}
											data-role={message.role}
										>
											{message.role === "assistant" ? <Markdown text={message.text} /> : message.text}
										</article>
									))}
									{previewValue?.messages.length === 0 && <Text>{t("noPreview")}</Text>}
								</div>
								<Button hierarchy="primary" pending={recoveryAction.pending} onClick={recover}>
									{t("recover")}
								</Button>
								<ErrorLine text={recoveryAction.error} />
								{recovered !== undefined && (
									<Stack className={styles.recovered} gap="xSmall">
										<Text>{t("recovered")}</Text>
										<Text className={styles.meta}>
											{t("recoveredEntries")}: {recovered.entries}
										</Text>
										{recovered.warnings.map((warning) => (
											<Text key={warning}>{warning}</Text>
										))}
										<Button onClick={() => links.open({ kind: "workspace", workspace: recovered.session })}>
											{t("openRecovered")}
										</Button>
									</Stack>
								)}
							</>
						)}
					</Stack>
				</div>
			</Stack>
		</Container>
	);
}
