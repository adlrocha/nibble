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

/** Prepends an older page without repeating messages a refresh or another page already retained. */
export function prependOlderMessages(
	current: readonly ClaudeMessage[],
	latest: readonly ClaudeMessage[],
	incoming: readonly ClaudeMessage[],
): ClaudeMessage[] {
	const known = new Set([...current, ...latest].map(({ id }) => id));
	return [...incoming.filter(({ id }) => !known.has(id)), ...current];
}
