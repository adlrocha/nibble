// What is left to settle before a pull request merges. Each point says who found it, leads to its code, and is settled
// by asking the agent for a fix or by the owner saying it is fine.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Link, Text } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon, ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./app.module.css";
import { CommentForm } from "./comments.tsx";
import { COMMENT_MAX, type CodeRef, type Pull, type PullKey, type ReviewNow } from "./contract.ts";
import { type Explaining, Refs } from "./explain.tsx";
import { messages } from "./messages.ts";
import { explainedPoints, githubPoints, openPoints, type Point } from "./needs.ts";
import { type PullsHeld, Tag } from "./parts.tsx";
import { placeWords, wholePull } from "./places.ts";

type NeedsProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly pull: Pull;
	readonly review: ReviewNow;
	readonly explaining: Explaining;
	readonly onReview: (review: ReviewNow) => void;
	readonly onRef: (ref: CodeRef) => void;
};

/** Every point of a pull request, open or settled. */
export function pointsOf(pull: Pull, { ignored }: ReviewNow, { explanation }: Explaining): Point[] {
	return [...githubPoints(pull, ignored), ...(explanation === undefined ? [] : explainedPoints(explanation))];
}

export function Needs(props: NeedsProps) {
	const { held, pullKey, pull, review, explaining, onReview } = props;
	const { t } = useMessages(messages);
	const { explanation, isKnown, isRunning, error, start } = explaining;
	const { run, pending, error: refused } = useAction(held);
	const points = pointsOf(pull, review, explaining);
	const open = openPoints(points, review.settled);
	const settled = points.filter((point) => !open.includes(point));
	const isCurrent = explanation?.headSha === pull.headSha;
	const change = async (call: Change) => {
		const answer = await run(call);
		if (answer.kind === "done") onReview(answer.value);
	};
	return (
		<section aria-label={t("needs")} className={styles.points}>
			<div className={styles.bar}>
				<Heading level={2}>{t("needs")}</Heading>
				<Button
					density="compact"
					disabled={!isKnown}
					hierarchy={isCurrent ? "tertiary" : "secondary"}
					iconStart={<AutoAwesomeIcon />}
					onClick={() => void start()}
					pending={isRunning}
				>
					{t(explanation === undefined ? "explain" : "explainAgain")}
				</Button>
			</div>
			<Text className={styles.meta}>
				{isRunning
					? t("explaining")
					: explanation === undefined
						? t("explainNote")
						: isCurrent
							? t("explainedBy", explanation.agent)
							: t("explainedEarlier")}
			</Text>
			<ErrorLine text={error ?? refused} />
			{open.length === 0 && isCurrent && <Text>{t("nothingLeft")}</Text>}
			<ul className={styles.cards}>
				{open.map((point) => (
					<PointCard
						held={held}
						pull={pull}
						pullKey={pullKey}
						onReview={onReview}
						onRef={props.onRef}
						key={point.id}
						onChange={change}
						pending={pending}
						point={point}
					/>
				))}
			</ul>
			{(settled.length > 0 || review.ignored.length > 0) && (
				<details className={styles.body}>
					<summary>{t("settled", settled.length + review.ignored.length)}</summary>
					<ul className={styles.cards}>
						{settled.map((point) => {
							const isAsked = review.settled.some(({ id, state }) => id === point.id && state === "asked");
							return (
								<li className={styles.bar} key={point.id}>
									<Text className={styles.settledWords}>{wordsOf(point, t)}</Text>
									<Tag tone="neutral">{t(isAsked ? "asked" : "fine")}</Tag>
									<Button
										density="compact"
										disabled={pending}
										hierarchy="tertiary"
										onClick={() =>
											void change((ctx) =>
												held.plain.settle({ ...pullKey, point: stateKey(point), settled: false }, ctx),
											)
										}
									>
										{t("openAgain")}
									</Button>
								</li>
							);
						})}
						{review.ignored.map((check) => (
							<li className={styles.bar} key={check}>
								<Text className={styles.settledWords}>{t("notCounted", check)}</Text>
								<Button
									density="compact"
									disabled={pending}
									hierarchy="tertiary"
									onClick={() =>
										void change((ctx) => held.plain.ignore({ ...pullKey, check, ignored: false }, ctx))
									}
								>
									{t("countAgain")}
								</Button>
							</li>
						))}
					</ul>
				</details>
			)}
		</section>
	);
}

/** A point as the server names it. */
const stateKey = ({ id, headSha }: Point) => ({ id, headSha });

/** The translator of this plugin's messages; named only for its type. */
const translator = () => useMessages(messages).t;
type Words = ReturnType<typeof translator>;

/** A point in one sentence. */
function wordsOf({ kind, title, text }: Point, t: Words): string {
	if (kind === "concern") return text;
	return t("point", kind, title);
}

/** The comment that asks for a point's fix, for the owner to change before it is kept. */
function requestOf(point: Point, t: Words): string {
	const { kind, text, refs, url } = point;
	const about = [
		kind === "concern" ? "" : text,
		refs.length === 0 ? "" : t("inCode", refs.map(placeWords).join("; ")),
		url ?? "",
	].filter(Boolean);
	return [`${t("ask", kind)} ${wordsOf(point, t)}`, ...about].join("\n").slice(0, COMMENT_MAX);
}

/** A call that changes the review, for `run`. */
type Change = (ctx: Parameters<Parameters<ReturnType<typeof useAction>["run"]>[0]>[0]) => Promise<ReviewNow>;

type CardProps = Pick<NeedsProps, "held" | "pullKey" | "pull" | "onReview" | "onRef"> & {
	readonly point: Point;
	readonly pending: boolean;
	readonly onChange: (change: Change) => Promise<void>;
};

function PointCard({ held, pullKey, pull, onReview, onRef, point, pending, onChange }: CardProps) {
	const { t } = useMessages(messages);
	const saving = useAction(held);
	const [isAsking, setAsking] = useState(false);
	const { kind, source, title, text, refs, url } = point;
	return (
		<li className={styles.card} data-point={kind}>
			<div className={styles.bar}>
				<Tag tone={kind === "violated" || kind === "check" || kind === "conflict" ? "negative" : "warning"}>
					{t("kind", kind)}
				</Tag>
				<span className={styles.meta}>{t("source", source)}</span>
			</div>
			{kind === "concern" ? <Markdown text={text} /> : <Text>{t("point", kind, title)}</Text>}
			{kind !== "concern" && text !== "" && <Markdown text={text} />}
			<Refs onRef={onRef} refs={refs} />
			{url !== null && (
				<Link href={url} rel="noreferrer" target="_blank">
					{t("seeCheck")}
				</Link>
			)}
			{isAsking ? (
				<CommentForm
					error={saving.error}
					initial={requestOf(point, t)}
					onCancel={() => setAsking(false)}
					onSave={async (body) => {
						const answer = await saving.run((ctx) =>
							held.plain.comment({ ...pullKey, ...wholePull(pull.headSha), body, point: stateKey(point) }, ctx),
						);
						if (answer.kind === "done") onReview(answer.value);
					}}
					pending={saving.pending}
				/>
			) : (
				<div className={styles.actions}>
					<Button density="compact" hierarchy="secondary" onClick={() => setAsking(true)}>
						{t("askForFix")}
					</Button>
					{source !== "github" && (
						<Button
							density="compact"
							disabled={pending}
							hierarchy="tertiary"
							onClick={() =>
								void onChange((ctx) =>
									held.plain.settle({ ...pullKey, point: stateKey(point), settled: true }, ctx),
								)
							}
						>
							{t("fine")}
						</Button>
					)}
					{kind === "check" && (
						<Button
							density="compact"
							disabled={pending}
							hierarchy="tertiary"
							onClick={() =>
								void onChange((ctx) => held.plain.ignore({ ...pullKey, check: title, ignored: true }, ctx))
							}
						>
							{t("dontCount")}
						</Button>
					)}
				</div>
			)}
		</li>
	);
}
