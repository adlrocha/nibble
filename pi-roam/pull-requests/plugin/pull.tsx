// One pull request to review: what is left to settle, what changed, its files with the owner's comments, sending those
// to the pull request's review chat, and merging.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, ButtonLink, Heading, IconButton, Text } from "@earendil-works/elanor-react";
import {
	ArrowBackIcon,
	CheckIcon,
	ErrorLine,
	OpenInNewIcon,
	RefreshIcon,
	useAction,
	useLinks,
	useMessages,
	useWarmCodeColors,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./app.module.css";
import { CommentCard, CommentForm } from "./comments.tsx";
import type { CodeRef, Comment, PullDetail, PullFile, PullKey, ReviewNow } from "./contract.ts";
import { Changed, useExplanation } from "./explain.tsx";
import { FileSection } from "./file.tsx";
import { Merge } from "./merge.tsx";
import { messages } from "./messages.ts";
import { explainedPoints, openPoints } from "./needs.ts";
import { Needs } from "./needs.tsx";
import { PullChips, type PullsHeld, Size } from "./parts.tsx";
import { commentsOf, wholePull } from "./places.ts";

/** A file with more changed lines starts closed. */
const LARGE = 2_000;
const NO_COMMENTS: readonly Comment[] = [];

type PullProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly onBack: () => void;
};

export function PullView({ held, pullKey, onBack }: PullProps) {
	const { t } = useMessages(messages);
	useWarmCodeColors();
	const { plain } = held;
	const { repository, number } = pullKey;
	const reading = useAction(held);
	const marking = useAction(held);
	const { overlap } = reading;
	const mark = marking.overlap;
	const [detail, setDetail] = useState<PullDetail>();
	const [review, setReview] = useState<ReviewNow>();
	/** How often the owner changed the review here. A read that began before the last change is older than it. */
	const changes = useRef(0);
	const onReview = useCallback((changed: ReviewNow) => {
		changes.current += 1;
		setReview(changed);
	}, []);
	/** Files opened or closed by hand; the others follow their mark and size. */
	const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({});
	const [target, setTarget] = useState<CodeRef>();
	const load = useCallback(
		async (fresh: boolean) => {
			const before = changes.current;
			const answer = await overlap((ctx) =>
				Promise.all([plain.detail({ repository, number, fresh }, ctx), plain.review({ repository, number }, ctx)]),
			);
			if (answer.kind !== "done") return;
			setDetail(answer.value[0]);
			if (changes.current === before) setReview(answer.value[1]);
		},
		[number, overlap, plain, repository],
	);
	useEffect(() => void load(false), [load]);

	const files = useMemo(() => detail?.files ?? [], [detail]);
	const general = review?.comments.filter(({ path }) => path === "") ?? [];
	const { byFile, gone } = useMemo(
		() => commentsOf(files, review?.comments.filter(({ path }) => path !== "") ?? []),
		[files, review],
	);
	const explaining = useExplanation(held, pullKey, detail?.pull.headSha);
	const isViewed = ({ path, digest }: PullFile) =>
		review?.viewed.some((one) => one.path === path && one.digest === digest) === true;
	const isOpen = (file: PullFile) => opened[file.path] ?? (!isViewed(file) && file.added + file.removed <= LARGE);
	const onOpen = useCallback((path: string, open: boolean) => setOpened((now) => ({ ...now, [path]: open })), []);
	const goTo = useCallback(
		(ref: CodeRef) => {
			onOpen(ref.path, true);
			setTarget({ ...ref });
		},
		[onOpen],
	);
	const setViewed = async ({ path, digest }: PullFile, viewed: boolean) => {
		const answer = await mark((ctx) => plain.setViewed({ repository, number, path, digest, viewed }, ctx));
		if (answer.kind !== "done") return;
		onReview(answer.value);
		// The mark decides again, so that a push that changes the file shows it.
		setOpened(({ [path]: _byHand, ...others }) => others);
	};
	const pull = detail?.pull;
	const { explanation } = explaining;
	const left =
		explanation === undefined || explanation.headSha !== pull?.headSha
			? null
			: openPoints(explainedPoints(explanation), review?.settled ?? []).length;
	const isMoved =
		pull !== undefined && review !== undefined && review.sentTo !== null && review.sentTo !== pull.headSha;
	return (
		<div className={styles.app}>
			<header className={styles.header}>
				<div className={styles.bar}>
					<Button hierarchy="tertiary" iconStart={<ArrowBackIcon />} onClick={onBack}>
						{t("back")}
					</Button>
					<Text className={styles.meta}>
						{repository} #{number}
					</Text>
					<IconButton
						aria-label={t("refresh")}
						disabled={reading.pending}
						hierarchy="tertiary"
						onClick={() => void load(true)}
					>
						<RefreshIcon />
					</IconButton>
				</div>
				{pull !== undefined && (
					<>
						<Heading level={1}>{pull.title}</Heading>
						<div className={styles.pullMeta}>
							{detail?.state !== undefined && detail.state !== "open" && (
								<strong>{t("state", detail.state)}</strong>
							)}
							<PullChips ignored={review?.ignored ?? []} pull={pull} />
							<Size added={pull.added} removed={pull.removed} />
							<span>{pull.author}</span>
							<TimeAgo at={pull.updated} />
							<span className={styles.branch}>
								{pull.head} → {pull.base}
							</span>
							<ButtonLink
								density="compact"
								hierarchy="tertiary"
								href={pull.url}
								iconStart={<OpenInNewIcon />}
								rel="noreferrer"
								target="_blank"
							>
								{t("onGitHub")}
							</ButtonLink>
						</div>
					</>
				)}
				<ErrorLine text={reading.error} />
				{isMoved && <Text>{t("moved")}</Text>}
				{review !== undefined && <Send held={held} onReview={onReview} pullKey={pullKey} review={review} />}
				{detail !== undefined && review !== undefined && (
					<Merge
						detail={detail}
						held={held}
						onMerged={setDetail}
						openPoints={left}
						pullKey={pullKey}
						review={review}
					/>
				)}
			</header>
			{detail === undefined || pull === undefined ? (
				reading.pending && <Text className={styles.meta}>{t("loading")}</Text>
			) : (
				<div className={styles.browser}>
					<nav aria-label={t("files", files.length)} className={styles.tree}>
						<Text className={styles.meta}>{t("viewedCount", files.filter(isViewed).length, files.length)}</Text>
						{files.map((file) => (
							<button
								className={styles.treeFile}
								key={file.path}
								onClick={() => goTo({ path: file.path, hunk: null, label: "" })}
								title={file.path}
								type="button"
							>
								<span className={styles.treeName}>
									{isViewed(file) && <CheckIcon />}
									<bdi>{file.path}</bdi>
								</span>
								<Size added={file.added} removed={file.removed} />
							</button>
						))}
					</nav>
					<div className={styles.scroll}>
						{review !== undefined && (
							<>
								<Needs
									explaining={explaining}
									held={held}
									onRef={goTo}
									onReview={onReview}
									pull={pull}
									pullKey={pullKey}
									review={review}
								/>
								<General
									comments={general}
									headSha={pull.headSha}
									held={held}
									onReview={onReview}
									pullKey={pullKey}
								/>
							</>
						)}
						{explanation !== undefined && <Changed explanation={explanation} onRef={goTo} />}
						{detail.body.trim() !== "" && (
							<details className={styles.body}>
								<summary>{t("description")}</summary>
								<Markdown text={detail.body} />
							</details>
						)}
						{gone.length > 0 && (
							<section className={styles.points}>
								<Heading level={3}>{t("gone")}</Heading>
								{gone.map((comment) => (
									<div key={comment.id}>
										<Text className={styles.meta}>{comment.path}</Text>
										<CommentCard
											comment={comment}
											held={held}
											isOutdated
											onReview={onReview}
											pullKey={pullKey}
										/>
									</div>
								))}
							</section>
						)}
						<Text className={styles.meta}>{t("lineHint")}</Text>
						<ErrorLine text={marking.error} />
						{files.map((file) => (
							<FileSection
								comments={byFile.get(file.path) ?? NO_COMMENTS}
								file={file}
								headSha={pull.headSha}
								held={held}
								isOpen={isOpen(file)}
								isViewed={isViewed(file)}
								// A new diff is read anew; the same one stays as it is, its comment being written too.
								key={`${file.path}:${file.digest}:${pull.headSha}`}
								onOpen={onOpen}
								onReview={onReview}
								onViewed={(one, viewed) => void setViewed(one, viewed)}
								pullKey={pullKey}
								target={target?.path === file.path ? target : undefined}
							/>
						))}
					</div>
				</div>
			)}
		</div>
	);
}

type GeneralProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly headSha: string;
	readonly comments: readonly Comment[];
	readonly onReview: (review: ReviewNow) => void;
};

/** Comments on the pull request as a whole, and writing one. */
function General({ held, pullKey, headSha, comments, onReview }: GeneralProps) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const [isWriting, setWriting] = useState(false);
	return (
		<section aria-label={t("general")} className={styles.points}>
			{comments.map((comment) => (
				<CommentCard
					comment={comment}
					held={held}
					isOutdated={false}
					key={comment.id}
					onReview={onReview}
					pullKey={pullKey}
				/>
			))}
			{isWriting ? (
				<CommentForm
					error={error}
					initial=""
					onCancel={() => setWriting(false)}
					onSave={async (body) => {
						const answer = await run((ctx) =>
							held.plain.comment({ ...pullKey, ...wholePull(headSha), body }, ctx),
						);
						if (answer.kind !== "done") return;
						onReview(answer.value);
						setWriting(false);
					}}
					pending={pending}
				/>
			) : (
				<div className={styles.actions}>
					<Button density="compact" hierarchy="tertiary" onClick={() => setWriting(true)}>
						{t("writeGeneral")}
					</Button>
				</div>
			)}
		</section>
	);
}

type SendProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly review: ReviewNow;
	readonly onReview: (review: ReviewNow) => void;
};

/** Sends the drafts to the pull request's review chat, and leads there. */
function Send({ held, pullKey, review: { comments, session }, onReview }: SendProps) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { run, pending, error } = useAction(held);
	const drafts = comments.filter(({ sentAt }) => sentAt === null).length;
	if (drafts === 0 && session === null) return null;
	return (
		<div className={styles.bar}>
			{drafts > 0 && (
				<Button
					hierarchy="primary"
					onClick={async () => {
						const answer = await run((ctx) => held.plain.send(pullKey, ctx));
						if (answer.kind === "done") onReview(answer.value);
					}}
					pending={pending}
				>
					{t("send", drafts)}
				</Button>
			)}
			{session !== null && (
				<Button hierarchy="secondary" onClick={() => links.open({ kind: "workspace", workspace: session })}>
					{t("openChat")}
				</Button>
			)}
			{drafts > 0 && <Text className={styles.meta}>{t("sendNote", session !== null)}</Text>}
			<ErrorLine text={error} />
		</div>
	);
}
