// Merging a pull request on GitHub: a first press says what is still open, a second one merges.
import { Button, Text } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./app.module.css";
import type { PullDetail, PullKey, ReviewNow } from "./contract.ts";
import { messages } from "./messages.ts";
import { holdingOf } from "./needs.ts";
import type { PullsHeld } from "./parts.tsx";

type MergeProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly detail: PullDetail;
	readonly review: ReviewNow;
	/** Points nobody settled, without GitHub's own, which are said by name; null when nobody explained this commit. */
	readonly openPoints: number | null;
	readonly onMerged: (detail: PullDetail) => void;
};

export function Merge({ held, pullKey, detail, review, openPoints, onMerged }: MergeProps) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const [isAsking, setAsking] = useState(false);
	const [isTaken, setTaken] = useState(false);
	const { pull, state } = detail;
	if (state !== "open") return null;
	const { failed, running, unnamed } = holdingOf(pull, review.ignored);
	const drafts = review.comments.filter(({ sentAt }) => sentAt === null).length;
	const left = [
		failed.length > 0 ? t("failing", failed.map(({ name }) => name).join(", ")) : "",
		running.length > 0 ? t("running", running.length) : "",
		unnamed === null ? "" : t("checks", unnamed),
		pull.review === "changes_requested" ? t("decision", "changes_requested") : "",
		openPoints === null ? t("notExplained") : openPoints > 0 ? t("pointsLeft", openPoints) : "",
		drafts > 0 ? t("unsent", drafts) : "",
	].filter(Boolean);
	const cannot = pull.draft ? t("cannotMergeDraft") : pull.conflicts === true ? t("cannotMergeConflict") : undefined;
	if (!isAsking)
		return (
			<div className={styles.bar}>
				<Button
					disabled={cannot !== undefined}
					hierarchy={left.length === 0 ? "primary" : "secondary"}
					onClick={() => setAsking(true)}
				>
					{t("merge")}
				</Button>
				{cannot !== undefined && <Text className={styles.meta}>{cannot}</Text>}
				{isTaken && <Text>{t("mergeTaken")}</Text>}
			</div>
		);
	return (
		<section aria-label={t("merge")} className={styles.card}>
			<Text>{t("mergeInto", pull.head, pull.base)}</Text>
			{left.length > 0 && (
				<>
					<Text className={styles.meta}>{t("stillOpen")}</Text>
					<ul className={styles.left}>
						{left.map((words) => (
							<li key={words}>{words}</li>
						))}
					</ul>
				</>
			)}
			<ErrorLine text={error} />
			<div className={styles.actions}>
				<Button
					hierarchy="primary"
					onClick={async () => {
						const answer = await run((ctx) => held.plain.merge({ ...pullKey, headSha: pull.headSha }, ctx));
						if (answer.kind !== "done") return;
						setAsking(false);
						// GitHub may hold it in a queue, or until its required checks pass.
						setTaken(answer.value.state === "open");
						onMerged(answer.value);
					}}
					pending={pending}
				>
					{t(left.length === 0 ? "mergeNow" : "mergeAnyway")}
				</Button>
				<Button disabled={pending} hierarchy="tertiary" onClick={() => setAsking(false)}>
					{t("cancel")}
				</Button>
			</div>
		</section>
	);
}
