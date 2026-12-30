// A native session's transcript as the start of a chat: the same steps and words Pi shows while it follows one.
import type { AssistantMessage, Message } from "@earendil-works/pi-roam/v1/worker";
import { CLAUDE_API, CLAUDE_TYPE, DEFAULT_MODEL, STEP_TOOL } from "./claude-contract.ts";
import type { LoggedEvent } from "./claude-log.ts";
import { wordsOf } from "./claude-steps.ts";

export type HistoryEntry = {
	readonly sourceId: string;
	readonly kind: "pi.user" | "pi.assistant" | "pi.tool-result";
	readonly model: Message[];
};

/** How much of a long session a chat starts with; Claude itself still knows all of it. */
const EVENTS_MAX = 600;
const RESULT_MAX = 20_000;

const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

/** Where the finished part of `events` ends: a turn still under way is followed, not copied. */
export function finishedIn(events: readonly LoggedEvent[], isWorking: boolean): LoggedEvent[] {
	return isWorking ? events.slice(0, events.findLastIndex(({ event }) => event.kind === "end") + 1) : [...events];
}

export function historyOf(all: readonly LoggedEvent[]): HistoryEntry[] {
	const cut =
		all.length <= EVENTS_MAX
			? 0
			: all.findIndex(({ event }, at) => at >= all.length - EVENTS_MAX && event.kind === "prompt");
	const events = cut < 0 ? all.slice(all.findLastIndex(({ event }) => event.kind === "prompt")) : all.slice(cut);
	const results = new Map(
		events.flatMap(({ event }) => (event.kind === "result" ? [[event.tool, event] as const] : [])),
	);
	const entries: HistoryEntry[] = [];
	let content: AssistantMessage["content"] = [];
	let tokens = 0;
	const add = (kind: HistoryEntry["kind"], message: Message) =>
		entries.push({ sourceId: String(entries.length), kind, model: [message] });
	const flush = (at: number, stopReason: "stop" | "toolUse") => {
		if (content.length === 0) return;
		add("pi.assistant", {
			role: "assistant",
			content,
			api: CLAUDE_API,
			provider: CLAUDE_TYPE,
			model: DEFAULT_MODEL,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, cost: FREE },
			stopReason,
			timestamp: at,
		});
		content = [];
	};
	let last = 0;
	for (const { event, at } of events) {
		last = at || last;
		if (event.kind === "prompt") {
			flush(last, "stop");
			add("pi.user", { role: "user", content: event.text, timestamp: last });
		} else if (event.kind === "text") content.push({ type: "text", text: event.text });
		else if (event.kind === "thinking") content.push({ type: "thinking", thinking: event.text });
		else if (event.kind === "usage") tokens = event.tokens;
		else if (event.kind === "end") flush(last, "stop");
		else if (event.kind === "tool") {
			const { id, name, input } = event;
			content.push({
				type: "toolCall",
				id,
				name: STEP_TOOL,
				arguments: { step: id, tool: name, ...wordsOf(name, input) },
			});
			flush(last, "toolUse");
			const result = results.get(id);
			add("pi.tool-result", {
				role: "toolResult",
				toolCallId: id,
				toolName: STEP_TOOL,
				content: [{ type: "text", text: (result?.text ?? "It didn't finish.").slice(0, RESULT_MAX) }],
				isError: result?.isError ?? true,
				timestamp: last,
			});
		}
	}
	flush(last, "stop");
	return entries;
}
