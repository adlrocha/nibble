// What the list and a pull request's own page both show.
import { Chip } from "@earendil-works/elanor-react";
import { type Held, useMessages } from "@earendil-works/pi-roam/v1/web";
import styles from "./app.module.css";
import type { Pull, Pulls } from "./contract.ts";
import { messages } from "./messages.ts";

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

const TONES = {
	passing: "positive",
	failing: "negative",
	pending: "warning",
	approved: "positive",
	changes_requested: "negative",
	required: "neutral",
} as const;

/** What GitHub says of a pull request, in chips. */
export function PullChips({ pull }: { readonly pull: Pull }) {
	const { t } = useMessages(messages);
	return (
		<>
			{pull.draft && (
				<Chip.Root density="compact" variant="outline">
					<Chip.Label>{t("draft")}</Chip.Label>
				</Chip.Root>
			)}
			{pull.checks !== null && (
				<Chip.Root density="compact" semantic={TONES[pull.checks]} variant="soft">
					<Chip.Label>{t("checks", pull.checks)}</Chip.Label>
				</Chip.Root>
			)}
			{pull.review !== null && (
				<Chip.Root density="compact" semantic={TONES[pull.review]} variant="soft">
					<Chip.Label>{t("decision", pull.review)}</Chip.Label>
				</Chip.Root>
			)}
		</>
	);
}
