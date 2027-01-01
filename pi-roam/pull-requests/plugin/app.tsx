// The Pull requests app: every repository the owner works in with its open pull requests, or one of them to review.
import { Button, Heading, IconButton, Input, Text } from "@earendil-works/elanor-react";
import {
	type AppProps,
	ErrorLine,
	KeepOffIcon,
	RefreshIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useCallback, useEffect, useState } from "react";
import styles from "./app.module.css";
import {
	DAYS,
	type Days,
	type OpenPulls,
	type Pull,
	type PullKey,
	Pulls,
	QUIET_AFTER,
	type Repository,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { PullChips, type PullsHeld, Size } from "./parts.tsx";
import { PullView } from "./pull.tsx";

const DAYS_KEY = "nibble.pulls.days";

function keptDays(): Days {
	const kept = Number(localStorage.getItem(DAYS_KEY));
	return DAYS.find((days) => days === kept) ?? 30;
}

export function PullsAppView({ route }: AppProps<PullKey | null>) {
	const hold = useHeld(Pulls, {}, []);
	if (hold.kind === "loading") return null;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "unavailable") return <ErrorLine text={hold.why} />;
	const open = route.value;
	return open === null ? (
		<PullList held={hold.held} onOpen={route.go} />
	) : (
		<PullView
			held={hold.held}
			key={`${open.repository}#${open.number}`}
			onBack={() => route.go(null)}
			pullKey={open}
		/>
	);
}

function PullList({ held, onOpen }: { readonly held: PullsHeld; readonly onOpen: (key: PullKey) => void }) {
	const { t } = useMessages(messages);
	const { plain } = held;
	const reading = useAction(held);
	const { overlap } = reading;
	const pinning = useAction(held);
	const [days, setDays] = useState<Days>(keptDays);
	const [repositories, setRepositories] = useState<readonly Repository[]>();
	const [filter, setFilter] = useState("");
	const [folder, setFolder] = useState<string>();
	/** Counts Refresh presses: each repository reads its list again. */
	const [round, setRound] = useState(0);
	const load = useCallback(
		async (fresh: boolean) => {
			const answer = await overlap((ctx) => plain.repositories({ days, fresh }, ctx));
			return answer.kind === "done" ? answer.value : undefined;
		},
		[days, overlap, plain],
	);
	useEffect(() => {
		let isCurrent = true;
		void load(round > 0).then((found) => {
			if (isCurrent && found !== undefined) setRepositories(found);
		});
		return () => {
			isCurrent = false;
		};
	}, [load, round]);
	const pin = async () => {
		const answer = await pinning.run((ctx) => plain.pin({ folder: folder ?? "" }, ctx));
		if (answer.kind !== "done") return;
		setFolder(undefined);
		const found = await load(false);
		if (found !== undefined) setRepositories(found);
	};
	const unpin = async (repository: string) => {
		const answer = await pinning.run((ctx) => plain.unpin({ repository }, ctx));
		const found = answer.kind === "done" ? await load(false) : undefined;
		if (found !== undefined) setRepositories(found);
	};
	return (
		<div className={styles.app}>
			<header className={styles.header}>
				<div className={styles.bar}>
					<Heading level={1}>{t("appTitle")}</Heading>
					<IconButton
						aria-label={t("refresh")}
						hierarchy="tertiary"
						onClick={() => setRound((now) => now + 1)}
						disabled={reading.pending}
					>
						<RefreshIcon />
					</IconButton>
				</div>
				<div className={styles.bar}>
					<Input
						aria-label={t("filter")}
						onChange={(event) => setFilter(event.currentTarget.value)}
						placeholder={t("filter")}
						value={filter}
					/>
					<Button hierarchy="secondary" onClick={() => setFolder("")}>
						{t("addRepository")}
					</Button>
				</div>
				<fieldset className={styles.choices}>
					<legend className={styles.meta}>{t("span")}</legend>
					{DAYS.map((choice) => (
						<Button
							aria-pressed={days === choice}
							density="compact"
							hierarchy={days === choice ? "secondary" : "tertiary"}
							key={choice}
							onClick={() => {
								localStorage.setItem(DAYS_KEY, String(choice));
								setDays(choice);
							}}
						>
							{t("days", choice)}
						</Button>
					))}
				</fieldset>
				{folder !== undefined && (
					<form
						className={styles.bar}
						onSubmit={(event) => {
							event.preventDefault();
							void pin();
						}}
					>
						<Input
							aria-label={t("folder")}
							autoFocus
							onChange={(event) => setFolder(event.currentTarget.value)}
							placeholder={t("folderExample")}
							value={folder}
						/>
						<Button disabled={folder.trim() === ""} hierarchy="primary" pending={pinning.pending} type="submit">
							{t("add")}
						</Button>
						<Button hierarchy="tertiary" onClick={() => setFolder(undefined)}>
							{t("cancel")}
						</Button>
					</form>
				)}
				<ErrorLine text={pinning.error} />
				<ErrorLine text={reading.error} />
			</header>
			<div className={styles.scroll}>
				{repositories === undefined && reading.pending && <Text className={styles.meta}>{t("loading")}</Text>}
				{repositories?.length === 0 && <Text className={styles.meta}>{t("noRepositories")}</Text>}
				{repositories?.map((one) => (
					<RepositoryPulls
						filter={filter.trim().toLowerCase()}
						held={held}
						key={one.repository}
						onOpen={onOpen}
						onUnpin={one.pinned ? () => void unpin(one.repository) : undefined}
						repository={one}
						round={round}
					/>
				))}
			</div>
		</div>
	);
}

type RepositoryProps = {
	readonly held: PullsHeld;
	readonly repository: Repository;
	readonly filter: string;
	readonly round: number;
	readonly onOpen: (key: PullKey) => void;
	readonly onUnpin: (() => void) | undefined;
};

/** One repository's pull requests. It reads them itself, so one GitHub refuses leaves the others shown. */
function RepositoryPulls({
	held,
	repository: { repository, folder },
	filter,
	round,
	onOpen,
	onUnpin,
}: RepositoryProps) {
	const { t } = useMessages(messages);
	const { plain } = held;
	const { overlap, error, pending } = useAction(held);
	const [open, setOpen] = useState<OpenPulls>();
	const pulls = open?.pulls;
	useEffect(() => {
		let isCurrent = true;
		void overlap((ctx) => plain.list({ repository, fresh: round > 0 }, ctx)).then((answer) => {
			if (isCurrent && answer.kind === "done") setOpen(answer.value);
		});
		return () => {
			isCurrent = false;
		};
	}, [overlap, plain, repository, round]);
	const shown = pulls?.filter((pull) =>
		[pull.title, pull.author, pull.head, `#${pull.number}`].some((text) => text.toLowerCase().includes(filter)),
	);
	const since = Date.now() - QUIET_AFTER;
	// Somebody who filters looks for one: nothing stays folded.
	const quiet = filter === "" ? (shown?.filter(({ updated }) => updated < since) ?? []) : [];
	const lively = shown?.filter((pull) => !quiet.includes(pull)) ?? [];
	const row = (pull: Pull) => (
		<PullRow key={pull.number} onOpen={() => onOpen({ repository, number: pull.number })} pull={pull} />
	);
	return (
		<section aria-label={repository} className={styles.repository}>
			<div className={styles.repositoryHead}>
				<Heading level={2}>{repository}</Heading>
				<span className={styles.meta} title={folder}>
					{open?.total}
				</span>
				{onUnpin !== undefined && (
					<IconButton aria-label={t("unpin", repository)} density="compact" hierarchy="tertiary" onClick={onUnpin}>
						<KeepOffIcon />
					</IconButton>
				)}
			</div>
			<ErrorLine text={error} />
			{pulls === undefined && pending && <Text className={styles.meta}>{t("loading")}</Text>}
			{pulls?.length === 0 && <Text className={styles.meta}>{t("noPulls")}</Text>}
			{pulls !== undefined && pulls.length > 0 && shown?.length === 0 && (
				<Text className={styles.meta}>{t("noMatch")}</Text>
			)}
			{open !== undefined && open.total > open.pulls.length && (
				<Text className={styles.meta}>{t("cut", open.pulls.length, open.total)}</Text>
			)}
			{lively.map(row)}
			{quiet.length > 0 && (
				<details className={styles.quiet}>
					<summary>{t("quiet", quiet.length)}</summary>
					{quiet.map(row)}
				</details>
			)}
		</section>
	);
}

function PullRow({ pull, onOpen }: { readonly pull: Pull; readonly onOpen: () => void }) {
	return (
		<button className={styles.pull} onClick={onOpen} type="button">
			<span className={styles.pullTitle}>
				{pull.title} <span className={styles.meta}>#{pull.number}</span>
			</span>
			<span className={styles.pullMeta}>
				<PullChips pull={pull} />
				<Size added={pull.added} removed={pull.removed} />
				<span>{pull.author}</span>
				<TimeAgo at={pull.updated} />
				<span className={styles.branch}>{pull.head}</span>
			</span>
		</button>
	);
}
