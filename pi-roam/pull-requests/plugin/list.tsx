// The dashboard's parts: every repository's pull requests read at once, and sorted by what each needs from the owner.
import { Button, Heading, IconButton, Text } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon, ErrorLine, KeepOffIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useCallback, useEffect, useState } from "react";
import styles from "./app.module.css";
import { type Board, type Mark, type Pull, type PullKey, QUIET_AFTER, type Repository } from "./contract.ts";
import { messages } from "./messages.ts";
import { STAGES, type Stage, stageOf } from "./needs.ts";
import { PullChips, type PullsHeld, Size, Tag } from "./parts.tsx";

/** How often the lists are read again while an agent explains. */
const ASK_EVERY = 4_000;

/** What a repository answered last, by its name; the last answer stays while another is read. */
export type Boards = Readonly<Record<string, { readonly board?: Board; readonly error?: string }>>;

/** Reads the repositories' lists, each by itself: one GitHub refuses leaves the others shown. */
export function useBoards(held: PullsHeld, repositories: readonly Repository[] | undefined, round: number) {
	const { plain } = held;
	const { overlap, pending } = useAction(held);
	const [boards, setBoards] = useState<Boards>({});
	const read = useCallback(
		async (repository: string, fresh: boolean) => {
			const answer = await overlap((ctx) => plain.list({ repository, fresh }, ctx));
			setBoards((now) => ({
				...now,
				[repository]:
					answer.kind === "done" ? { board: answer.value } : { ...now[repository], error: answer.error },
			}));
		},
		[overlap, plain],
	);
	useEffect(() => {
		for (const { repository } of repositories ?? []) void read(repository, round > 0);
	}, [read, repositories, round]);
	const busy = (repositories ?? [])
		.map(({ repository }) => repository)
		.filter((repository) => boards[repository]?.board?.marks.some(({ explaining }) => explaining))
		.join("\n");
	useEffect(() => {
		if (busy === "") return;
		const timer = setInterval(() => {
			for (const repository of busy.split("\n")) void read(repository, false);
		}, ASK_EVERY);
		return () => clearInterval(timer);
	}, [busy, read]);
	return { boards, pending, read };
}

/** A pull request as the dashboard shows it. */
export type Entry = {
	readonly repository: string;
	readonly pull: Pull;
	readonly mark: Mark | undefined;
	readonly ignored: readonly string[];
	readonly stage: Stage;
};

/** Every pull request of `repositories`, last touched first. */
export function entriesOf(repositories: readonly Repository[], boards: Boards): Entry[] {
	return repositories
		.flatMap(({ repository }) => {
			const board = boards[repository]?.board;
			if (board === undefined) return [];
			const { marks, ignored } = board;
			return board.pulls.map((pull) => {
				const mark = marks.find(({ number }) => number === pull.number);
				return { repository, pull, mark, ignored, stage: stageOf(pull, mark, ignored) };
			});
		})
		.sort((a, b) => b.pull.updated - a.pull.updated);
}

const matches = ({ repository, pull }: Entry, filter: string) =>
	[pull.title, pull.author, pull.head, `#${pull.number}`, repository].some((text) =>
		text.toLowerCase().includes(filter),
	);

type StagesProps = {
	readonly held: PullsHeld;
	readonly entries: readonly Entry[];
	readonly filter: string;
	readonly onOpen: (key: PullKey) => void;
	readonly onExplained: (repository: string) => void;
};

/** The pull requests by what they need, the owner's turn first. */
export function Stages({ held, entries, filter, onOpen, onExplained }: StagesProps) {
	const { t } = useMessages(messages);
	const shown = entries.filter((entry) => matches(entry, filter));
	const since = Date.now() - QUIET_AFTER;
	const isQuiet = ({ pull, mark }: Entry) => pull.updated < since && (mark?.sentTo ?? null) === null;
	const quiet = shown.filter(isQuiet);
	const rows = (of: readonly Entry[]) =>
		of.map((entry) => (
			<PullRow
				entry={entry}
				key={`${entry.repository}#${entry.pull.number}`}
				onOpen={() => onOpen({ repository: entry.repository, number: entry.pull.number })}
			/>
		));
	// Somebody who filters looks for one: nothing stays folded.
	const isOpen = filter === "" ? undefined : true;
	return (
		<>
			{entries.length > 0 && shown.length === 0 && <Text className={styles.meta}>{t("noMatch")}</Text>}
			{STAGES.map((stage) => {
				const here = shown.filter((entry) => entry.stage === stage && !isQuiet(entry));
				if (here.length === 0) return null;
				if (stage === "bots")
					return (
						<details className={styles.quiet} key={stage} open={isOpen}>
							<summary>{t("bots", here.length)}</summary>
							{rows(here)}
						</details>
					);
				return (
					<section aria-label={t("stage", stage)} className={styles.repository} key={stage}>
						<div className={styles.repositoryHead}>
							<Heading level={2}>{t("stage", stage)}</Heading>
							<span className={styles.meta}>{here.length}</span>
							{(stage === "again" || stage === "ready") && (
								<ExplainAll entries={here} held={held} onExplained={onExplained} />
							)}
						</div>
						<Text className={styles.meta}>{t("stageNote", stage)}</Text>
						{rows(here)}
					</section>
				);
			})}
			{quiet.length > 0 && (
				<details className={styles.quiet} open={isOpen}>
					<summary>{t("quiet", quiet.length)}</summary>
					{rows(quiet)}
				</details>
			)}
		</>
	);
}

type ExplainAllProps = Pick<StagesProps, "held" | "entries" | "onExplained">;

/** Has the group's pull requests explained ahead of reading them, the ones that aren't yet. */
function ExplainAll({ held, entries, onExplained }: ExplainAllProps) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const left = entries.filter(({ mark }) => mark !== undefined && mark.openPoints === null && !mark.explaining);
	if (left.length === 0) return null;
	return (
		<>
			<Button
				density="compact"
				hierarchy="tertiary"
				iconStart={<AutoAwesomeIcon />}
				onClick={async () => {
					await run((ctx) =>
						Promise.all(
							left.map(({ repository, pull: { number } }) =>
								held.plain.explain({ repository, number, fresh: false }, ctx),
							),
						),
					);
					for (const repository of new Set(left.map((entry) => entry.repository))) onExplained(repository);
				}}
				pending={pending}
			>
				{t("explainAll", left.length)}
			</Button>
			<ErrorLine text={error} />
		</>
	);
}

function PullRow({ entry, onOpen }: { readonly entry: Entry; readonly onOpen: () => void }) {
	const { t } = useMessages(messages);
	const { repository, pull, mark, ignored } = entry;
	return (
		<button className={styles.pull} onClick={onOpen} type="button">
			<span className={styles.pullTitle}>
				{pull.title} <span className={styles.meta}>#{pull.number}</span>
			</span>
			<span className={styles.pullMeta}>
				<span>{repository}</span>
				{mark !== undefined && mark.drafts > 0 && <Tag tone="warning">{t("unsent", mark.drafts)}</Tag>}
				{mark?.explaining === true && <Tag tone="neutral">{t("beingExplained")}</Tag>}
				{mark?.explainFailed === true && <Tag tone="negative">{t("explainFailed")}</Tag>}
				{mark !== undefined && mark.openPoints !== null && (
					<Tag tone={mark.openPoints === 0 ? "positive" : "warning"}>{t("pointsLeft", mark.openPoints)}</Tag>
				)}
				<PullChips ignored={ignored} pull={pull} />
				<Size added={pull.added} removed={pull.removed} />
				<span>{pull.author}</span>
				<TimeAgo at={pull.updated} />
				<span className={styles.branch}>{pull.head}</span>
			</span>
		</button>
	);
}

type RepositoriesProps = {
	readonly repositories: readonly Repository[];
	readonly boards: Boards;
	readonly onUnpin: (repository: string) => void;
};

/** Where the pull requests come from, and why one has no answer. */
export function Repositories({ repositories, boards, onUnpin }: RepositoriesProps) {
	const { t } = useMessages(messages);
	return (
		<section aria-label={t("repositories")} className={styles.repository}>
			<Heading level={2}>{t("repositories")}</Heading>
			{repositories.map(({ repository, folder, pinned }) => {
				const { board, error } = boards[repository] ?? {};
				return (
					<section aria-label={repository} key={repository}>
						<div className={styles.repositoryHead}>
							<Text title={folder}>{repository}</Text>
							<span className={styles.meta}>
								{board === undefined ? (error === undefined ? t("loading") : "") : t("open", board.total)}
							</span>
							{pinned && (
								<IconButton
									aria-label={t("unpin", repository)}
									density="compact"
									hierarchy="tertiary"
									onClick={() => onUnpin(repository)}
								>
									<KeepOffIcon />
								</IconButton>
							)}
						</div>
						<ErrorLine text={error} />
						{board !== undefined && board.total > board.pulls.length && (
							<Text className={styles.meta}>{t("cut", board.pulls.length, board.total)}</Text>
						)}
					</section>
				);
			})}
		</section>
	);
}
