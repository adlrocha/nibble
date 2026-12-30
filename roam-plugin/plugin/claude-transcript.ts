// Read-only, version-tolerant presentation of Claude's JSONL transcripts. Nothing here influences lifecycle state.
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ClaudeMessage } from "./claude-contract.ts";

const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
export const TRANSCRIPT_PAGE_SIZE = 100;

type Raw = {
	type?: unknown;
	uuid?: unknown;
	parentUuid?: unknown;
	isSidechain?: unknown;
	timestamp?: unknown;
	message?: unknown;
};

type Entry = { readonly raw: Raw; readonly index: number };

/** Finds a transcript by its exact UUID filename, including custom Claude project-directory naming. */
export async function transcriptPath(sessionId: string, home = homedir()): Promise<string | undefined> {
	if (!/^[a-f0-9-]{36}$/i.test(sessionId)) return undefined;
	const root = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
	const projects = join(root, "projects");
	let directories: string[];
	try {
		directories = await readdir(projects);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	const candidates = await Promise.all(
		directories.map(async (directory) => {
			const path = join(projects, directory, `${sessionId}.jsonl`);
			try {
				const info = await stat(path);
				return info.isFile() ? { path, modified: info.mtimeMs, size: info.size } : undefined;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw error;
			}
		}),
	);
	const found = candidates.filter((candidate) => candidate !== undefined).sort((a, b) => b.modified - a.modified)[0];
	if (found === undefined) return undefined;
	if (found.size > MAX_TRANSCRIPT_BYTES) throw new Error("The Claude transcript is too large to display safely");
	return found.path;
}

function object(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

function textOf(value: unknown): string {
	if (typeof value === "string") return value;
	if (!Array.isArray(value)) return "";
	return value
		.map((part) => {
			const block = object(part);
			return block?.type === "text" && typeof block.text === "string" ? block.text : "";
		})
		.filter(Boolean)
		.join("\n");
}

function rendered(raw: Raw): ClaudeMessage[] {
	if (raw.isSidechain === true || (raw.type !== "user" && raw.type !== "assistant")) return [];
	const message = object(raw.message);
	if (message === undefined) return [];
	const role = raw.type;
	const id = typeof raw.uuid === "string" ? raw.uuid : "unknown";
	const timestamp = typeof raw.timestamp === "string" ? raw.timestamp : undefined;
	const content = message.content;
	if (typeof content === "string") {
		return content ? [{ id, role, text: content, ...(timestamp ? { timestamp } : {}) }] : [];
	}
	if (!Array.isArray(content)) return [];
	return content.flatMap((part, index): ClaudeMessage[] => {
		const block = object(part);
		if (block === undefined) return [];
		const suffix = `${id}:${index}`;
		const base = { id: suffix, ...(timestamp ? { timestamp } : {}) };
		if (block.type === "text" && typeof block.text === "string" && block.text) {
			return [{ ...base, role, text: block.text }];
		}
		if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking) {
			return [{ ...base, role: "thinking", text: block.thinking }];
		}
		if (block.type === "tool_use" && typeof block.name === "string") {
			const input = "input" in block ? JSON.stringify(block.input, null, 2) : "";
			return [{ ...base, role: "tool", tool: block.name, text: input }];
		}
		if (block.type === "tool_result") {
			const text = textOf(block.content);
			return text ? [{ ...base, role: "tool", tool: "Result", text }] : [];
		}
		return [];
	});
}

export type TranscriptDocument = { readonly messages: ClaudeMessage[]; readonly branch: string };

/** Reconstructs the newest main conversation branch, including unrendered parent records needed to cross metadata. */
export function parseTranscriptDocument(text: string): TranscriptDocument {
	const entries: Entry[] = [];
	const byId = new Map<string, Entry>();
	for (const [index, line] of text.split("\n").entries()) {
		if (!line.trim()) continue;
		try {
			const value: unknown = JSON.parse(line);
			if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
			const raw = value as Raw;
			const entry = { raw, index };
			entries.push(entry);
			if (typeof raw.uuid === "string") byId.set(raw.uuid, entry);
		} catch (error) {
			// A trailing line may be incomplete while Claude appends it. Malformed interior records are presentation-only too.
			if (!(error instanceof SyntaxError)) throw error;
		}
	}
	const main = entries.filter(({ raw }) => raw.isSidechain !== true && typeof raw.uuid === "string");
	const newest = main.at(-1);
	if (newest === undefined) return { messages: [], branch: "" };
	const chain: Entry[] = [];
	const seen = new Set<string>();
	let current: Entry | undefined = newest;
	while (current !== undefined) {
		const id = current.raw.uuid;
		if (typeof id !== "string" || seen.has(id)) break;
		seen.add(id);
		chain.push(current);
		const parent: unknown = current.raw.parentUuid;
		current = typeof parent === "string" ? byId.get(parent) : undefined;
	}
	const messages = chain.reverse().flatMap(({ raw }) => rendered(raw));
	return { messages, branch: typeof newest.raw.uuid === "string" ? newest.raw.uuid : "" };
}

export function parseTranscript(text: string): ClaudeMessage[] {
	return parseTranscriptDocument(text).messages;
}

/** Final assistant text only: tool calls, thinking and sidechain steps are not a new answer to read. */
export function assistantAnsweredAt(text: string): number {
	const toolMessages = new Set<string>();
	const answers: { id?: string; at: number }[] = [];
	for (const line of text.split("\n")) {
		try {
			const raw = JSON.parse(line) as {
				type?: unknown;
				isSidechain?: unknown;
				timestamp?: unknown;
				message?: unknown;
			};
			if (typeof raw !== "object" || raw === null || raw.type !== "assistant" || raw.isSidechain === true) continue;
			const message = object(raw.message);
			if (message === undefined) continue;
			const id = typeof message.id === "string" ? message.id : undefined;
			const content = message.content;
			const callsTool =
				message.stop_reason === "tool_use" ||
				(Array.isArray(content) && content.some((part) => object(part)?.type === "tool_use"));
			if (callsTool && id !== undefined) toolMessages.add(id);
			const hasText =
				typeof content === "string"
					? content.trim() !== ""
					: Array.isArray(content) &&
						content.some((part) => {
							const block = object(part);
							return block?.type === "text" && typeof block.text === "string" && block.text.trim() !== "";
						});
			if (hasText && !callsTool && typeof raw.timestamp === "string") {
				const at = Date.parse(raw.timestamp);
				if (Number.isFinite(at)) answers.push({ ...(id ? { id } : {}), at });
			}
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
		}
	}
	return answers.filter(({ id }) => id === undefined || !toolMessages.has(id)).at(-1)?.at ?? 0;
}

/** Newest final assistant answer's own timestamp, never the reader's clock or a user prompt. */
export async function transcriptAnsweredAt(sessionId: string, home?: string): Promise<number> {
	const path = await transcriptPath(sessionId, home);
	return path === undefined ? 0 : assistantAnsweredAt(await readFile(path, "utf8"));
}

/** Last transcript write time, used only as a read/unread activity fact. */
export async function transcriptActivityAt(sessionId: string, home?: string): Promise<number | undefined> {
	const path = await transcriptPath(sessionId, home);
	return path === undefined ? undefined : Math.floor((await stat(path)).mtimeMs);
}

export async function readTranscript(sessionId: string, home?: string): Promise<TranscriptDocument> {
	const path = await transcriptPath(sessionId, home);
	return path === undefined ? { messages: [], branch: "" } : parseTranscriptDocument(await readFile(path, "utf8"));
}

/** A chronological page with a stable message-ID cursor and the current branch's leaf identity. */
export function transcriptPage(
	document: TranscriptDocument,
	beforeId?: string,
): { messages: ClaudeMessage[]; branch: string; nextBeforeId?: string } {
	const { messages } = document;
	const before = beforeId === undefined ? messages.length : messages.findIndex(({ id }) => id === beforeId);
	if (before < 0) throw new Error("The transcript cursor is no longer on the current branch");
	const start = Math.max(0, before - TRANSCRIPT_PAGE_SIZE);
	return {
		messages: messages.slice(start, before),
		branch: document.branch,
		...(start > 0 ? { nextBeforeId: messages[start]!.id } : {}),
	};
}
