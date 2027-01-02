// Review comments on the page: one as it stands, and the form that writes one.
import { Button, Text, TextArea } from "@earendil-works/elanor-react";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import styles from "./app.module.css";
import { COMMENT_MAX, type Comment, type PullKey, type ReviewNow } from "./contract.ts";
import { messages } from "./messages.ts";
import type { PullsHeld } from "./parts.tsx";
import { isWhole } from "./places.ts";

type FormProps = {
	readonly initial: string;
	readonly pending: boolean;
	readonly error: string | undefined;
	readonly onSave: (body: string) => void;
	readonly onCancel: () => void;
};

/** Writes a comment. Ctrl or Cmd with Enter saves it. */
export function CommentForm({ initial, pending, error, onSave, onCancel }: FormProps) {
	const { t } = useMessages(messages);
	const [body, setBody] = useState(initial);
	const words = body.trim();
	const save = () => {
		if (words !== "") onSave(words);
	};
	return (
		<form
			className={styles.comment}
			onSubmit={(event) => {
				event.preventDefault();
				save();
			}}
		>
			<TextArea
				aria-label={t("commentLabel")}
				autoFocus
				maxLength={COMMENT_MAX}
				onChange={(event) => setBody(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
					event.preventDefault();
					save();
				}}
				value={body}
			/>
			<ErrorLine text={error} />
			<div className={styles.actions}>
				<Button disabled={words === ""} hierarchy="secondary" pending={pending} type="submit">
					{t("save")}
				</Button>
				<Button hierarchy="tertiary" onClick={onCancel}>
					{t("cancel")}
				</Button>
			</div>
		</form>
	);
}

type CardProps = {
	readonly held: PullsHeld;
	readonly pullKey: PullKey;
	readonly comment: Comment;
	/** Whether its lines are gone from the diff: it then shows what they said. */
	readonly isOutdated: boolean;
	readonly onReview: (review: ReviewNow) => void;
};

/** A comment; a draft can still be changed, and any can be removed. */
export function CommentCard({ held, pullKey, comment, isOutdated, onReview }: CardProps) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const [isEditing, setEditing] = useState(false);
	const { id } = comment;
	if (isEditing)
		return (
			<CommentForm
				error={error}
				initial={comment.body}
				onCancel={() => setEditing(false)}
				onSave={async (body) => {
					const answer = await run((ctx) => held.plain.edit({ ...pullKey, id, body }, ctx));
					if (answer.kind !== "done") return;
					onReview(answer.value);
					setEditing(false);
				}}
				pending={pending}
			/>
		);
	return (
		<article className={styles.comment} data-comment={id}>
			<Text className={styles.meta}>
				{[
					isWhole(comment) ? t("wholePull") : t("lines", comment.line, comment.endLine),
					comment.side === "old" ? t("beforeChange") : "",
					isOutdated ? t("outdated") : "",
					comment.sentAt === null ? t("draft") : t("sent"),
				]
					.filter(Boolean)
					.join(" · ")}
			</Text>
			{isOutdated && <pre className={styles.quote}>{comment.quote.join("\n")}</pre>}
			<div className={styles.words}>{comment.body}</div>
			<ErrorLine text={error} />
			<div className={styles.actions}>
				{comment.sentAt === null && (
					<Button density="compact" hierarchy="tertiary" onClick={() => setEditing(true)}>
						{t("edit")}
					</Button>
				)}
				<Button
					density="compact"
					hierarchy="tertiary"
					onClick={async () => {
						const answer = await run((ctx) => held.plain.remove({ ...pullKey, id }, ctx));
						if (answer.kind === "done") onReview(answer.value);
					}}
					pending={pending}
				>
					{t("remove")}
				</Button>
			</div>
		</article>
	);
}
