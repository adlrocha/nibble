// What the list and a pull request's own page both show.
import { Chip } from "@earendil-works/elanor-react";
import { type Held, useMessages } from "@earendil-works/pi-roam/v1/web";
import styles from "./app.module.css";
import type { Pull, Pulls } from "./contract.ts";
import { messages } from "./messages.ts";
import { holdingOf } from "./needs.ts";

/** The plugin's calls, as the page holds them. */
export type PullsHeld = Held<typeof Pulls, readonly []>;

/** The size of a change. */
export function Size({ added, removed }: { readonly added: number; readonly removed: number }) {
	return (
		<span className={styles.size}>
			<span className={styles.plus}>+{added}</span> <span className={styles.minus}>−{removed}</span>
		</span>
	);
}

type TagProps = { readonly tone: "positive" | "negative" | "warning" | "neutral"; readonly children: string };

/** A short word about a pull request. */
export function Tag({ tone, children }: TagProps) {
	return (
		<Chip.Root density="compact" semantic={tone} variant="soft">
			<Chip.Label>{children}</Chip.Label>
		</Chip.Root>
	);
}

/** Failed checks named in a chip; the others are counted. */
const NAMED = 2;
const REVIEW_TONES = { approved: "positive", changes_requested: "negative", required: "neutral" } as const;
const UNNAMED_TONES = { failing: "negative", pending: "warning" } as const;

/** What GitHub says of a pull request, in chips, without the checks the owner doesn't count. */
export function PullChips({ pull, ignored }: { readonly pull: Pull; readonly ignored: readonly string[] }) {
	const { t } = useMessages(messages);
	const { failed, running, unnamed } = holdingOf(pull, ignored);
	const names = failed.slice(0, NAMED).map(({ name }) => name);
	const isClear = pull.checks !== null && failed.length + running.length === 0 && unnamed === null;
	return (
		<>
			{pull.draft && <Tag tone="neutral">{t("draft")}</Tag>}
			{pull.conflicts === true && <Tag tone="negative">{t("conflicts")}</Tag>}
			{pull.conflicts === null && <Tag tone="neutral">{t("conflictsUnknown")}</Tag>}
			{failed.length > 0 && <Tag tone="negative">{t("failed", names.join(", "), failed.length - names.length)}</Tag>}
			{running.length > 0 && <Tag tone="warning">{t("running", running.length)}</Tag>}
			{unnamed !== null && <Tag tone={UNNAMED_TONES[unnamed]}>{t("checks", unnamed)}</Tag>}
			{isClear && <Tag tone="positive">{t("checks", "passing")}</Tag>}
			{pull.review !== null && <Tag tone={REVIEW_TONES[pull.review]}>{t("decision", pull.review)}</Tag>}
		</>
	);
}
