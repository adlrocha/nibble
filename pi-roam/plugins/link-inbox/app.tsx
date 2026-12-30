// The Link inbox app: paste a link (and why you're saving it), see every saved link newest first, filter and search,
// archive or delete a card right in the list, open one to read its summaries and thread. The list scrolls; the
// capture box and the tabs stay put. The inbox object is owner-only; the things layer owns each link's access.

import { Button, IconButton, Input, Text } from "@earendil-works/elanor-react";
import { PI_WORKSPACE, Workspace } from "@earendil-works/pi-roam/v1";
import {
	type AppProps,
	ArchiveIcon,
	DeleteIcon,
	ErrorLine,
	InboxIcon,
	SearchField,
	UnarchiveIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import styles from "./app.module.css";
import { Inbox, type LinkId, LinkKind, type LinkRow } from "./contract.ts";
import { LinkDetail } from "./detail.tsx";
import { messages } from "./messages.ts";
import type { AppMode } from "./route.ts";

export function InboxApp({ route }: AppProps<AppMode>) {
	const mode = route.value;
	return (
		<div className={styles.app} data-link-inbox={mode.kind}>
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
	const [matches, setMatches] = useState<readonly string[]>();
	const inbox = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(inbox);
	const overlap = action.overlap;
	useEffect(() => {
		const query = search.trim();
		if (query.length === 0 || inbox === undefined) {
			setMatches(undefined);
			return;
		}
		let current = true;
		void overlap(async (ctx) => {
			const found = await inbox.plain.search({ query }, ctx);
			if (current) setMatches(found);
		});
		return () => {
			current = false;
		};
	}, [inbox, overlap, search]);
	if (hold.kind === "loading") return <Text>…</Text>;
	if (hold.kind !== "ready") return <ErrorLine text={hold.kind === "failed" ? hold.error : hold.why} />;
	const rows = hold.held.data.links.rows;
	const open = rows.filter((row) => row.archived !== 1).length;
	const shown = rows.filter((row) => {
		if ((row.archived === 1) !== archived) return false;
		if (search.trim().length === 0) return true;
		return matches?.some((link) => link === row.link) === true;
	});
	return (
		<>
			<header className={styles.header}>
				<span className={styles.brand}>
					<InboxIcon /> Link inbox
				</span>
				<Capture />
				<div className={styles.tabs}>
					<Button hierarchy={archived ? "tertiary" : "secondary"} onClick={() => route.go({ kind: "inbox" })}>
						{t("openTab")} · {open}
					</Button>
					<Button hierarchy={archived ? "secondary" : "tertiary"} onClick={() => route.go({ kind: "archived" })}>
						{t("archivedTab")} · {rows.length - open}
					</Button>
					<div className={styles.search}>
						<SearchField value={search} onChange={setSearch} placeholder={t("search")} />
					</div>
					{archived && rows.some((row) => row.archived === 1) && <DeleteArchived />}
				</div>
				<ErrorLine text={action.error} />
			</header>
			<div className={styles.scroll}>
				{shown.length === 0 ? (
					<div className={styles.empty}>
						<Text>
							{search.trim().length > 0
								? action.pending
									? t("searching")
									: t("noResults")
								: rows.length === 0 && !archived
									? t("emptyInbox")
									: t("emptyArchived")}
						</Text>
					</div>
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
			</div>
		</>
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
			<div className={styles.captureRow}>
				<Input
					value={url}
					onValueChange={(next: string) => setUrl(next)}
					placeholder={t("urlPlaceholder")}
					aria-label={t("urlLabel")}
					inputMode="url"
					data-link-inbox-url
				/>
				<Button type="submit" hierarchy="primary" disabled={!valid} pending={action.pending} data-link-inbox-save>
					{t("save")}
				</Button>
			</div>
			<Input
				value={note}
				onValueChange={(next: string) => setNote(next)}
				placeholder={t("noteLabel")}
				aria-label={t("noteLabel")}
				data-link-inbox-note
			/>
			<ErrorLine text={action.error} />
		</form>
	);
}

/** One link in the list: title or URL, source state, the preferred summary's first lines, and its actions. */
export function LinkCard({ row, onOpen }: { readonly row: LinkRow; readonly onOpen: () => void }) {
	const { t } = useMessages(messages);
	const preferred = row.summaries.find((summary) => summary.preferred === 1) ?? row.summaries[0];
	const busy = row.fetch.status === "fetching" || row.fetch.status === "pending";
	return (
		<li className={styles.card} data-link-inbox-card={row.link}>
			<button type="button" className={styles.cardOpen} onClick={onOpen}>
				<span className={styles.cardTop}>
					<span className={styles.cardHost}>{hostOf(row.url)}</span>
					{row.fetch.author !== undefined && <span className={styles.cardAuthor}>{row.fetch.author}</span>}
					<span className={styles.cardDate}>{dateOf(row.createdAt)}</span>
				</span>
				<span className={styles.cardTitle}>{row.fetch.title ?? row.note ?? row.url}</span>
				{row.note !== undefined && row.fetch.title !== undefined && (
					<span className={styles.cardNote}>{row.note}</span>
				)}
				{busy && <span className={styles.cardStatus}>{t("fetching")}</span>}
				{!busy && row.fetch.status === "failed" && <span className={styles.cardError}>{t("fetchFailed")}</span>}
				{!busy && row.fetch.error !== undefined && <span className={styles.cardError}>{row.fetch.error}</span>}
				{preferred !== undefined ? (
					<span className={styles.cardSummary}>{firstLines(preferred.markdown)}</span>
				) : (
					!busy &&
					row.fetch.status === "fetched" &&
					row.fetch.error === undefined && <span className={styles.cardStatus}>{t("summarizing")}</span>
				)}
			</button>
			<CardActions row={row} />
		</li>
	);
}

/** One click empties the Archived tab: every archived link deleted after a confirm. */
function DeleteArchived() {
	const { t } = useMessages(messages);
	const inbox = useHeld(Inbox, {}, ["links"]);
	const place = useHeld(Workspace, { workspace: PI_WORKSPACE }, []);
	const action = useAction(place.kind === "ready" ? place.held : undefined);
	if (inbox.kind !== "ready" || place.kind !== "ready" || place.held.can.move === undefined) return null;
	const move = place.held.can.move;
	return (
		<Button
			hierarchy="tertiary"
			semantic="negative"
			pending={action.pending}
			onClick={() => {
				const archived = inbox.held.data.links.rows.filter((row) => row.archived === 1);
				if (!window.confirm(t("deleteArchivedConfirm", archived.length))) return;
				void action.run(async (ctx) => {
					for (const row of archived) await move.removeThing({ thing: row.link as LinkId }, ctx);
				});
			}}
			data-link-inbox-delete-archived
		>
			{t("deleteArchived")}
		</Button>
	);
}

/** Archive/unarchive and delete on the card itself, through the link thing's own grants. */
function CardActions({ row }: { readonly row: LinkRow }) {
	const { t } = useMessages(messages);
	const hold = useHeld(LinkKind.contract, { workspace: PI_WORKSPACE, thing: row.link as LinkId }, []);
	const place = useHeld(Workspace, { workspace: PI_WORKSPACE }, []);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	if (hold.kind !== "ready") return null;
	const write = hold.held.can.write;
	const move = place.kind === "ready" ? place.held.can.move : undefined;
	return (
		<div className={styles.cardActions}>
			{write !== undefined && (
				<IconButton
					aria-label={row.archived === 1 ? t("unarchive") : t("archive")}
					title={row.archived === 1 ? t("unarchive") : t("archive")}
					hierarchy="tertiary"
					onClick={() =>
						void action.run((ctx) => write.setArchived({ archived: row.archived === 1 ? 0 : 1 }, ctx))
					}
					data-link-inbox-card-archive={row.link}
				>
					{row.archived === 1 ? <UnarchiveIcon /> : <ArchiveIcon />}
				</IconButton>
			)}
			{move?.removeThing !== undefined && (
				<IconButton
					aria-label={t("delete")}
					title={t("delete")}
					hierarchy="tertiary"
					onClick={() => {
						if (!window.confirm(t("deleteConfirm"))) return;
						void action.run((ctx) => move.removeThing({ thing: row.link as LinkId }, ctx));
					}}
					data-link-inbox-card-delete={row.link}
				>
					<DeleteIcon />
				</IconButton>
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

function dateOf(at: number): string {
	return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function firstLines(markdown: string): string {
	return markdown
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.slice(0, 3)
		.join(" ")
		.replace(/[*_`#]/g, "")
		.slice(0, 320);
}
