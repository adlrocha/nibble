// The Pull requests app: every open pull request of the repositories the owner works in, by what it needs, or one of
// them to review and merge.
import { Button, Heading, IconButton, Input, Text } from "@earendil-works/elanor-react";
import { type AppProps, ErrorLine, RefreshIcon, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useState } from "react";
import styles from "./app.module.css";
import { DAYS, type Days, type PullKey, Pulls, type Repository } from "./contract.ts";
import { entriesOf, Repositories, Stages, useBoards } from "./list.tsx";
import { messages } from "./messages.ts";
import type { PullsHeld } from "./parts.tsx";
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
	const lists = useBoards(held, repositories, round);
	const entries = entriesOf(repositories ?? [], lists.boards);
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
						disabled={reading.pending || lists.pending}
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
				{repositories !== undefined && repositories.length > 0 && (
					<>
						{entries.length === 0 && (
							<Text className={styles.meta}>{t(lists.pending ? "loading" : "noPulls")}</Text>
						)}
						<Stages
							entries={entries}
							filter={filter.trim().toLowerCase()}
							held={held}
							onExplainStarted={(repository) => void lists.read(repository, false)}
							onOpen={onOpen}
						/>
						<Repositories
							boards={lists.boards}
							onUnpin={(repository) => void unpin(repository)}
							repositories={repositories}
						/>
					</>
				)}
			</div>
		</div>
	);
}
