// The Link inbox app: paste a link (and why you're saving it), see every saved link newest first, filter and search,
// open one to read its summaries and thread. The inbox object is owner-only; the things layer owns each link's access.

import { Button, Input, Stack, Text } from "@earendil-works/elanor-react";
import {
	type AppProps,
	ErrorLine,
	InboxIcon,
	SearchField,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./app.module.css";
import { Inbox, type LinkId, type LinkRow } from "./contract.ts";
import { LinkDetail } from "./detail.tsx";
import { messages } from "./messages.ts";
import type { AppMode } from "./route.ts";

export function InboxApp({ route }: AppProps<AppMode>) {
	const mode = route.value;
	return (
		<div className={styles.app} data-link-inbox={mode.kind}>
			<header className={styles.header}>
				<Button hierarchy="tertiary" onClick={() => route.go({ kind: "inbox" })} iconStart={<InboxIcon />}>
					Link inbox
				</Button>
			</header>
			{mode.kind === "link" ? (
				<LinkDetail link={mode.link} onBack={() => route.go({ kind: "inbox" })} />
			) : (
				<InboxList archived={mode.kind === "archived"} route={route} />
			)}
		</div>
	);
}

function InboxList({ archived, route }: { readonly archived: boolean; readonly route: AppProps<AppMode>["route"] }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Inbox, {}, ["links"]);
	const [search, setSearch] = useState("");
	if (hold.kind === "loading") return <Text>…</Text>;
	if (hold.kind !== "ready") return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
	const rows = hold.held.data.links.rows;
	const shown = rows.filter((row) => {
		if ((row.archived === 1) !== archived) return false;
		if (search.trim().length === 0) return true;
		const words = search.toLowerCase();
		return (
			row.url.toLowerCase().includes(words) ||
			(row.note ?? "").toLowerCase().includes(words) ||
			(row.fetch.title ?? "").toLowerCase().includes(words) ||
			row.summaries.some((summary) => summary.markdown.toLowerCase().includes(words))
		);
	});
	return (
		<Stack gap="medium">
			<Capture />
			<div className={styles.tabs}>
				<Button hierarchy={archived ? "tertiary" : "secondary"} onClick={() => route.go({ kind: "inbox" })}>
					{t("openTab")} ({rows.filter((row) => row.archived !== 1).length})
				</Button>
				<Button hierarchy={archived ? "secondary" : "tertiary"} onClick={() => route.go({ kind: "archived" })}>
					{t("archivedTab")} ({rows.filter((row) => row.archived === 1).length})
				</Button>
				<SearchField value={search} onChange={setSearch} placeholder={t("search")} aria-label={t("search")} />
			</div>
			{shown.length === 0 ? (
				<Text>
					{rows.length === 0 && !archived
						? t("emptyInbox")
						: search.length > 0
							? t("noResults")
							: t("emptyArchived")}
				</Text>
			) : (
				<ul className={styles.list}>
					{shown.map((row) => (
						<LinkCard
							key={row.link}
							row={row}
							onOpen={() => route.go({ kind: "link", link: row.link as LinkId })}
						/>
					))}
				</ul>
			)}
		</Stack>
	);
}

/** The capture box: a URL and an optional why, saved into the inbox. */
function Capture() {
	const { t } = useMessages(messages);
	const hold = useHeld(Inbox, {}, []);
	const [url, setUrl] = useState("");
	const [note, setNote] = useState("");
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const valid = /^https?:\/\/\S+$/i.test(url.trim());
	return (
		<form
			className={styles.capture}
			onSubmit={(event) => {
				event.preventDefault();
				if (!valid || hold.kind !== "ready") return;
				void action.run(async (ctx) => {
					await hold.held.plain.add(
						{ url: url.trim(), note: note.trim().length === 0 ? undefined : note.trim() },
						ctx,
					);
					setUrl("");
					setNote("");
				});
			}}
		>
			<Stack gap="small">
				<Input
					value={url}
					onValueChange={(next: string) => setUrl(next)}
					placeholder={t("urlPlaceholder")}
					aria-label={t("urlLabel")}
					inputMode="url"
					data-link-inbox-url
				/>
				<Input
					value={note}
					onValueChange={(next: string) => setNote(next)}
					placeholder={t("noteLabel")}
					aria-label={t("noteLabel")}
					data-link-inbox-note
				/>
				<Button type="submit" hierarchy="primary" disabled={!valid} pending={action.pending} data-link-inbox-save>
					{t("save")}
				</Button>
				<ErrorLine text={action.error} />
			</Stack>
		</form>
	);
}

/** One link in the list: its title or URL, its state, and the first summary's first lines. */
function LinkCard({ row, onOpen }: { readonly row: LinkRow; readonly onOpen: () => void }) {
	const { t } = useMessages(messages);
	const preferred = row.summaries.find((summary) => summary.preferred === 1) ?? row.summaries[0];
	const status =
		row.fetch.status === "fetching" || row.fetch.status === "pending"
			? t("fetching")
			: row.fetch.status === "failed"
				? t("fetchFailed")
				: row.summaries.length === 0
					? t("summarizing")
					: undefined;
	return (
		<li className="link-inbox-card" data-link-inbox-card={row.link}>
			<button type="button" className={styles.cardOpen} onClick={onOpen}>
				<span className={styles.cardTitle}>{row.fetch.title ?? row.note ?? row.url}</span>
				<span className={styles.cardUrl}>{row.url}</span>
				{row.fetch.author !== undefined && <span className={styles.cardAuthor}>{row.fetch.author}</span>}
				{status !== undefined && <span className={styles.cardStatus}>{status}</span>}
				{row.fetch.error !== undefined && <span className={styles.cardError}>{row.fetch.error}</span>}
				{preferred !== undefined && <span className={styles.cardSummary}>{firstLines(preferred.markdown)}</span>}
			</button>
		</li>
	);
}

function firstLines(markdown: string): string {
	return markdown
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.slice(0, 3)
		.join(" ")
		.slice(0, 400);
}
