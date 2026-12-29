// Reconciles an already loaded older range with a refreshed newest page as Claude appends messages.
import type { ClaudeMessage } from "./claude-contract.ts";

/** Appends can move the newest window over IDs already loaded: keep only the older copy, never a duplicate or gap. */
export function mergeTranscriptPages(
	older: readonly ClaudeMessage[],
	latest: readonly ClaudeMessage[],
): ClaudeMessage[] {
	const shown = new Set(latest.map(({ id }) => id));
	return [...older.filter(({ id }) => !shown.has(id)), ...latest];
}
