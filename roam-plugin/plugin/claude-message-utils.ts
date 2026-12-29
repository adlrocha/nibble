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

/** Carries messages the newest page evicted into the older range, so the next stable-ID lookup cannot skip them. */
export function preserveEvictedMessages(
	older: readonly ClaudeMessage[],
	previousLatest: readonly ClaudeMessage[],
	nextLatest: readonly ClaudeMessage[],
): ClaudeMessage[] {
	const stillShown = new Set(nextLatest.map(({ id }) => id));
	return mergeTranscriptPages(older, previousLatest).filter(({ id }) => !stillShown.has(id));
}
