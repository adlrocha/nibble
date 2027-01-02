// A changed file of a pull request: its head with the "viewed" mark, and its diff, read when it comes near the screen.
import { Button, Chip, Text } from "@earendil-works/elanor-react";
import { ChevronRightIcon, ErrorLine, ExpandMoreIcon, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./app.module.css";
import { CommentCard, CommentForm } from "./comments.tsx";
import type { Comment, Hunk, PullFile, PullKey, ReviewNow } from "./contract.ts";
import { Diff } from "./diff.tsx";
import { messages } from "./messages.ts";
import { type PullsHeld, Size } from "./parts.tsx";
import { type Lines, placeOf, quoteOf, rowsOf } from "./places.ts";

/** How far below the screen a file's lines are read already. */
const NEAR = "600px";

type FileProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly headSha: string;
	readonly file: PullFile;
	/** The file's comments. */
	readonly comments: readonly Comment[];
	readonly isViewed: boolean;
	readonly isOpen: boolean;
	readonly onOpen: (path: string, isOpen: boolean) => void;
	readonly onViewed: (file: PullFile, isViewed: boolean) => void;
	readonly onReview: (review: ReviewNow) => void;
	/** The hunk to bring into view; a new object each time it is asked. */
	readonly target: { readonly hunk: number | null } | undefined;
};

export function FileSection(props: FileProps) {
	const { file, isViewed, isOpen, onOpen, onViewed } = props;
	const { t } = useMessages(messages);
	return (
		<section aria-label={file.path} className={styles.file} data-file={file.path}>
			<div className={styles.fileHead}>
				<button
					aria-expanded={isOpen}
					aria-label={t("showFile", file.path)}
					className={styles.fileName}
					onClick={() => onOpen(file.path, !isOpen)}
					type="button"
				>
					{isOpen ? <ExpandMoreIcon /> : <ChevronRightIcon />}
					<span>{file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}</span>
				</button>
				{file.status !== "modified" && (
					<Chip.Root density="compact" variant="outline">
						<Chip.Label>{t("status", file.status)}</Chip.Label>
					</Chip.Root>
				)}
				<Size added={file.added} removed={file.removed} />
				<Button
					aria-pressed={isViewed}
					density="compact"
					hierarchy={isViewed ? "secondary" : "tertiary"}
					onClick={() => onViewed(file, !isViewed)}
				>
					{t("viewed")}
				</Button>
			</div>
			{isOpen && <FileLines {...props} />}
		</section>
	);
}

function FileLines({ held, pullKey, headSha, file, comments, onReview, target }: FileProps) {
	const { t } = useMessages(messages);
	const { plain } = held;
	const { repository, number } = pullKey;
	const { path, binary } = file;
	const box = useRef<HTMLDivElement>(null);
	const reading = useAction(held);
	const saving = useAction(held);
	const { overlap } = reading;
	const [isNear, setNear] = useState(false);
	const [hunks, setHunks] = useState<readonly Hunk[]>();
	const [selection, setSelection] = useState<Lines>();
	useEffect(() => {
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setNear(true);
			},
			{ rootMargin: NEAR },
		);
		if (box.current !== null) observer.observe(box.current);
		return () => observer.disconnect();
	}, []);
	// Asked for, it is read wherever it is: only its lines can be scrolled to.
	const isWanted = isNear || target !== undefined;
	useEffect(() => {
		if (!isWanted || binary) return;
		let isCurrent = true;
		void overlap((ctx) => plain.file({ repository, number, headSha, path }, ctx)).then((answer) => {
			if (isCurrent && answer.kind === "done") setHunks(answer.value);
		});
		return () => {
			isCurrent = false;
		};
	}, [binary, headSha, isWanted, number, overlap, path, plain, repository]);
	useEffect(() => {
		if (target === undefined || (hunks === undefined && !binary)) return;
		const head = target.hunk === null ? undefined : box.current?.querySelector(`[data-hunk="${target.hunk}"]`);
		(head ?? box.current?.parentElement)?.scrollIntoView({ block: "start" });
	}, [binary, hunks, target]);

	const rows = useMemo(() => rowsOf(hunks ?? []), [hunks]);
	const placed = useMemo(
		() => comments.map((comment) => ({ comment, row: placeOf(rows, comment) })),
		[comments, rows],
	);
	const card = useCallback(
		(comment: Comment, isOutdated: boolean) => (
			<CommentCard
				comment={comment}
				held={held}
				isOutdated={isOutdated}
				key={comment.id}
				onReview={onReview}
				pullKey={{ repository, number }}
			/>
		),
		[held, number, onReview, repository],
	);
	const { run, pending, error } = saving;
	const under = useMemo(() => {
		const shown = new Map<number, ReactNode[]>();
		const put = (row: number, one: ReactNode) => shown.set(row, [...(shown.get(row) ?? []), one]);
		for (const { comment, row } of placed) if (row !== undefined) put(row, card(comment, false));
		const end =
			selection === undefined
				? -1
				: rows.findIndex((row) => row.kind !== "head" && row[selection.side] === selection.to);
		if (selection !== undefined && end >= 0)
			put(
				end,
				<div key="form">
					<Text className={styles.meta}>{t("lines", selection.from, selection.to)}</Text>
					<CommentForm
						error={error}
						initial=""
						onCancel={() => setSelection(undefined)}
						onSave={async (body) => {
							const { side, from: line, to: endLine } = selection;
							const quote = quoteOf(rows, selection);
							const said = { repository, number, headSha, path, side, line, endLine, quote, body };
							const answer = await run((ctx) => plain.comment(said, ctx));
							if (answer.kind !== "done") return;
							onReview(answer.value);
							setSelection(undefined);
						}}
						pending={pending}
					/>
				</div>,
			);
		return shown;
	}, [card, error, headSha, number, onReview, path, pending, placed, plain, repository, rows, run, selection, t]);

	const isRead = hunks !== undefined || binary;
	return (
		<div className={styles.fileBody} data-read={isRead || undefined} ref={box}>
			<ErrorLine text={reading.error} />
			{!isRead && reading.error === undefined && <Text className={styles.meta}>{t("loading")}</Text>}
			{binary && <Text className={styles.meta}>{t("binary")}</Text>}
			{hunks?.length === 0 && <Text className={styles.meta}>{t("noLines")}</Text>}
			{isRead && placed.filter(({ row }) => row === undefined).map(({ comment }) => card(comment, true))}
			{rows.length > 0 && (
				<Diff onSelect={setSelection} path={path} rows={rows} selection={selection} under={under} />
			)}
		</div>
	);
}
