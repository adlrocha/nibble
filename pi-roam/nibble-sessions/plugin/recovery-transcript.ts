// Version-tolerant nibble transcript conversion. The output still names source records; the worker maps those names to
// Durable entry ids as it appends, keeping compaction heads and context edits on the imported active branch.
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type {
	AssistantMessage,
	JsonObject,
	Message,
	TextContent,
	ToolResultMessage,
	UserMessage,
} from "@earendil-works/pi-roam/v1/worker";
import type { SessionAgent } from "./recovery-contract.ts";

const gunzipAsync = promisify(gunzip);
const COMPACTION_PREFIX =
	"The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const COMPACTION_SUFFIX = "\n</summary>";

export type ImportedEdit = {
	readonly targetId: string;
	readonly action: "omit" | "replace";
	readonly message?: Message;
};

/** One source record's native entries. Claude can put several tool results in one JSONL record. */
export type ImportedEntry = {
	readonly sourceId: string;
	readonly kind: "pi.user" | "pi.assistant" | "pi.tool-result" | "pi.compaction" | "nibble.sessions.context";
	readonly model?: readonly Message[];
	readonly firstKeptId?: string;
	readonly edits?: readonly ImportedEdit[];
};

export type ParsedTranscript = {
	readonly entries: readonly ImportedEntry[];
	readonly warnings: readonly string[];
};

type SourceRecord = {
	readonly id: string;
	readonly parentId: string | null;
	readonly value: Record<string, unknown>;
	readonly line: number;
};

function object(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function string(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function timestamp(value: unknown, fallback: number): number {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return fallback;
}

function jsonObject(value: unknown): JsonObject {
	const found = object(value);
	return found === undefined ? {} : (found as JsonObject);
}

function sourceRecords(text: string, agent: SessionAgent, warnings: string[]): SourceRecord[] {
	const records: SourceRecord[] = [];
	let malformed = 0;
	const lines = text.split("\n");
	for (const [index, line] of lines.entries()) {
		if (line.trim() === "") continue;
		try {
			const value = object(JSON.parse(line));
			if (value === undefined) continue;
			if (agent === "claude" && value.isSidechain === true) continue;
			const id = agent === "claude" ? string(value.uuid) : string(value.id);
			if (id === undefined) continue;
			const parent = agent === "claude" ? value.parentUuid : value.parentId;
			records.push({ id, parentId: typeof parent === "string" ? parent : null, value, line: index + 1 });
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
			malformed += 1;
		}
	}
	if (malformed > 0) warnings.push(`Skipped ${malformed} malformed JSONL record${malformed === 1 ? "" : "s"}.`);
	return records;
}

/** Follows the newest leaf to the root. Pi retries and Claude branches do not become extra turns. */
function activeBranch(records: readonly SourceRecord[], warnings: string[]): SourceRecord[] {
	const newest = records.at(-1);
	if (newest === undefined) return [];
	const byId = new Map(records.map((record) => [record.id, record]));
	const branch: SourceRecord[] = [];
	const seen = new Set<string>();
	let current: SourceRecord | undefined = newest;
	while (current !== undefined) {
		if (seen.has(current.id)) {
			warnings.push("Stopped at a cycle in the transcript's parent links.");
			break;
		}
		seen.add(current.id);
		branch.push(current);
		if (current.parentId === null) break;
		const parent = byId.get(current.parentId);
		if (parent === undefined) {
			warnings.push(`The transcript starts at a partial branch: parent ${current.parentId} is missing.`);
			break;
		}
		current = parent;
	}
	return branch.reverse();
}

function piMessage(record: SourceRecord): Message | undefined {
	const value = object(record.value.message);
	const role = string(value?.role);
	if (value === undefined || (role !== "user" && role !== "assistant" && role !== "toolResult")) return undefined;
	const normalized: Record<string, unknown> = { ...value, timestamp: timestamp(value.timestamp, record.line) };
	if (role === "toolResult") {
		if (typeof normalized.toolCallId !== "string" || typeof normalized.toolName !== "string") return undefined;
	}
	if (role === "assistant") {
		if (!Array.isArray(normalized.content)) return undefined;
		// Older pi/omp records predate api and usage accounting. Fill absent metadata without touching message content;
		// present but malformed values remain for importedEntriesError to reject.
		normalized.provider ??= "unknown";
		normalized.model ??= "unknown";
		normalized.api ??= normalized.provider === "anthropic" ? "anthropic-messages" : "openai-completions";
		normalized.stopReason ??= normalized.content.some((part) => object(part)?.type === "toolCall")
			? "toolUse"
			: "stop";
		if (normalized.usage === undefined) {
			normalized.usage = {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
		} else if (object(normalized.usage) !== undefined) {
			const usage = object(normalized.usage)!;
			const cost = object(usage.cost);
			normalized.usage = {
				...usage,
				input: usage.input ?? 0,
				output: usage.output ?? 0,
				cacheRead: usage.cacheRead ?? 0,
				cacheWrite: usage.cacheWrite ?? 0,
				totalTokens:
					usage.totalTokens ??
					[usage.input, usage.output, usage.cacheRead, usage.cacheWrite].reduce<number>(
						(total, value) => total + (typeof value === "number" && Number.isFinite(value) ? value : 0),
						0,
					),
				cost: {
					...cost,
					input: cost?.input ?? 0,
					output: cost?.output ?? 0,
					cacheRead: cost?.cacheRead ?? 0,
					cacheWrite: cost?.cacheWrite ?? 0,
					total: cost?.total ?? 0,
				},
			};
		}
	}
	// pi and omp write pi-ai messages already. Validate their discriminator and the fields Durable needs, then retain
	// provider-native fields (usage, stop reasons, signatures) unchanged.
	return normalized as unknown as Message;
}

type ContentPart = TextContent | { type: "image"; data: string; mimeType: string };

function textParts(value: unknown): ContentPart[] {
	if (typeof value === "string") return [{ type: "text", text: value }];
	if (!Array.isArray(value)) return [];
	return value.flatMap((part): ContentPart[] => {
		const found = object(part);
		if (found?.type === "text" && typeof found.text === "string")
			return [{ type: "text" as const, text: found.text }];
		const source = object(found?.source);
		if (
			found?.type === "image" &&
			source?.type === "base64" &&
			typeof source.data === "string" &&
			typeof source.media_type === "string"
		)
			return [{ type: "image" as const, data: source.data, mimeType: source.media_type }];
		return [];
	});
}

function numberField(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function claudeAssistant(
	record: SourceRecord,
	message: Record<string, unknown>,
	toolNames: Map<string, string>,
): AssistantMessage {
	const content = Array.isArray(message.content) ? message.content : [];
	const parts = content.flatMap((part): AssistantMessage["content"] => {
		const found = object(part);
		switch (found?.type) {
			case "text":
				return typeof found.text === "string" ? [{ type: "text", text: found.text }] : [];
			case "thinking":
				return typeof found.thinking === "string"
					? [
							{
								type: "thinking",
								thinking: found.thinking,
								...(typeof found.signature === "string" ? { thinkingSignature: found.signature } : {}),
							},
						]
					: [];
			case "tool_use": {
				if (typeof found.id !== "string" || typeof found.name !== "string") return [];
				toolNames.set(found.id, found.name);
				return [{ type: "toolCall", id: found.id, name: found.name, arguments: jsonObject(found.input) }];
			}
			default:
				return [];
		}
	});
	const usage = object(message.usage);
	const input = numberField(usage?.input_tokens);
	const output = numberField(usage?.output_tokens);
	const cacheRead = numberField(usage?.cache_read_input_tokens);
	const cacheWrite = numberField(usage?.cache_creation_input_tokens);
	const stopReason =
		message.stop_reason === "tool_use" ? "toolUse" : message.stop_reason === "max_tokens" ? "length" : "stop";
	return {
		role: "assistant",
		content: parts,
		api: "anthropic-messages",
		provider: "anthropic",
		model: string(message.model) ?? "claude",
		usage: {
			input,
			output,
			cacheRead,
			cacheWrite,
			totalTokens: input + output + cacheRead + cacheWrite,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason,
		timestamp: timestamp(record.value.timestamp, record.line),
	};
}

function claudeEntries(record: SourceRecord, toolNames: Map<string, string>): ImportedEntry[] {
	const type = record.value.type;
	const message = object(record.value.message);
	if ((type !== "user" && type !== "assistant") || message === undefined || record.value.isMeta === true) return [];
	if (type === "assistant")
		return [{ sourceId: record.id, kind: "pi.assistant", model: [claudeAssistant(record, message, toolNames)] }];
	const content = message.content;
	const entries: ImportedEntry[] = [];
	if (Array.isArray(content)) {
		for (const part of content) {
			const found = object(part);
			if (found?.type !== "tool_result" || typeof found.tool_use_id !== "string") continue;
			const result: ToolResultMessage = {
				role: "toolResult",
				toolCallId: found.tool_use_id,
				toolName: toolNames.get(found.tool_use_id) ?? "tool",
				content: textParts(found.content),
				isError: found.is_error === true,
				timestamp: timestamp(record.value.timestamp, record.line),
			};
			entries.push({ sourceId: record.id, kind: "pi.tool-result", model: [result] });
		}
	}
	const text = textParts(content);
	if (text.length > 0) {
		const user: UserMessage = {
			role: "user",
			content: text,
			timestamp: timestamp(record.value.timestamp, record.line),
		};
		entries.push({ sourceId: record.id, kind: "pi.user", model: [user] });
	}
	return entries;
}

function replacementMessage(target: ImportedEntry | undefined, replacement: unknown): Message | undefined {
	const original = target?.model?.[0];
	const content = object(replacement)?.content;
	if (original === undefined || (typeof content !== "string" && !Array.isArray(content))) return undefined;
	// A pi context edit replaces only content; the original role and provider-native response fields stay intact.
	return { ...original, content } as Message;
}

/** Converts the newest active branch of a pi/omp/roam or Claude JSONL transcript. */
export function parseTranscript(text: string, agent: SessionAgent): ParsedTranscript {
	const warnings: string[] = [];
	const branch = activeBranch(sourceRecords(text, agent, warnings), warnings);
	const entries: ImportedEntry[] = [];
	const bySource = new Map<string, ImportedEntry>();
	const toolNames = new Map<string, string>();
	let edits: ImportedEdit[] = [];
	const append = (entry: ImportedEntry) => {
		const complete = edits.length === 0 ? entry : { ...entry, edits };
		edits = [];
		entries.push(complete);
		bySource.set(entry.sourceId, complete);
	};
	for (const record of branch) {
		if (agent === "claude") {
			for (const entry of claudeEntries(record, toolNames)) append(entry);
			continue;
		}
		if (record.value.type === "message") {
			const message = piMessage(record);
			if (message === undefined) continue;
			const kind =
				message.role === "user" ? "pi.user" : message.role === "assistant" ? "pi.assistant" : "pi.tool-result";
			append({ sourceId: record.id, kind, model: [message] });
			continue;
		}
		if (record.value.type === "compaction") {
			const summary = string(record.value.summary);
			if (summary === undefined) continue;
			const user: UserMessage = {
				role: "user",
				content: `${COMPACTION_PREFIX}${summary}${COMPACTION_SUFFIX}`,
				timestamp: timestamp(record.value.timestamp, record.line),
			};
			append({
				sourceId: record.id,
				kind: "pi.compaction",
				model: [user],
				...(typeof record.value.firstKeptEntryId === "string"
					? { firstKeptId: record.value.firstKeptEntryId }
					: {}),
			});
			continue;
		}
		if (record.value.type === "context_edit" && typeof record.value.targetId === "string") {
			const targetId = record.value.targetId;
			const replacement = record.value.replacement;
			if (replacement === null) edits.push({ targetId, action: "omit" });
			else {
				const message = replacementMessage(bySource.get(targetId), replacement);
				if (message === undefined) warnings.push(`Skipped an unsupported context edit of ${targetId}.`);
				else edits.push({ targetId, action: "replace", message });
			}
		}
	}
	// An edit at EOF still needs a later Durable carrier: attaching it to the entry it targets would require the
	// target's new id before that entry existed, and would drop a valid self-edit.
	if (edits.length > 0 && entries.length > 0)
		entries.push({ sourceId: `${entries.at(-1)!.sourceId}:context`, kind: "nibble.sessions.context", edits });
	return { entries, warnings };
}

function finite(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function contentPartsValid(value: unknown): boolean {
	return (
		Array.isArray(value) &&
		value.every((part) => {
			const found = object(part);
			return (
				(found?.type === "text" && typeof found.text === "string") ||
				(found?.type === "image" && typeof found.data === "string" && typeof found.mimeType === "string")
			);
		})
	);
}

function userMessageValid(value: unknown): value is UserMessage {
	const message = object(value);
	return (
		message?.role === "user" &&
		(typeof message.content === "string" || contentPartsValid(message.content)) &&
		finite(message.timestamp)
	);
}

function assistantMessageValid(value: unknown): value is AssistantMessage {
	const message = object(value);
	if (
		message?.role !== "assistant" ||
		typeof message.api !== "string" ||
		typeof message.provider !== "string" ||
		typeof message.model !== "string" ||
		!finite(message.timestamp) ||
		!["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"].includes(String(message.stopReason))
	)
		return false;
	const usage = object(message.usage);
	const cost = object(usage?.cost);
	if (
		![usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite, usage?.totalTokens].every(finite) ||
		![cost?.input, cost?.output, cost?.cacheRead, cost?.cacheWrite, cost?.total].every(finite)
	)
		return false;
	return (
		Array.isArray(message.content) &&
		message.content.every((part) => {
			const found = object(part);
			if (found?.type === "text") return typeof found.text === "string";
			if (found?.type === "thinking") return typeof found.thinking === "string";
			return (
				found?.type === "toolCall" &&
				typeof found.id === "string" &&
				typeof found.name === "string" &&
				object(found.arguments) !== undefined
			);
		})
	);
}

function toolResultValid(value: unknown): value is ToolResultMessage {
	const message = object(value);
	return (
		message?.role === "toolResult" &&
		typeof message.toolCallId === "string" &&
		typeof message.toolName === "string" &&
		contentPartsValid(message.content) &&
		typeof message.isError === "boolean" &&
		finite(message.timestamp)
	);
}

function nativeMessageValid(value: unknown): value is Message {
	return userMessageValid(value) || assistantMessageValid(value) || toolResultValid(value);
}

/**
 * Why structured entries cannot be written, or `undefined` when every entry is a valid native Durable payload. This
 * runs on both sides of the remote because `unknown()` is the wire representation of pi-ai's provider-native union.
 */
export function importedEntriesError(value: unknown): string | undefined {
	if (!Array.isArray(value)) return "imported entries are not an array";
	if (value.length === 0) return "the transcript has no importable conversation entries";
	for (const [index, raw] of value.entries()) {
		const entry = object(raw);
		const at = `entry ${index + 1}`;
		if (entry === undefined || typeof entry.sourceId !== "string" || entry.sourceId === "")
			return `${at} has no source id`;
		const kind = entry.kind;
		if (
			kind !== "pi.user" &&
			kind !== "pi.assistant" &&
			kind !== "pi.tool-result" &&
			kind !== "pi.compaction" &&
			kind !== "nibble.sessions.context"
		)
			return `${at} has unsupported kind ${String(kind)}`;
		if (kind === "nibble.sessions.context") {
			if (entry.model !== undefined) return `${at} carries model messages on a context-only entry`;
		} else {
			if (!Array.isArray(entry.model) || entry.model.length !== 1) return `${at} must carry exactly one message`;
			const message = entry.model[0];
			if (kind === "pi.user" && !userMessageValid(message)) return `${at} is not a valid user message`;
			if (kind === "pi.assistant" && !assistantMessageValid(message))
				return `${at} is not a valid assistant message with content and usage`;
			if (kind === "pi.tool-result" && !toolResultValid(message)) return `${at} is not a valid tool result`;
			if (kind === "pi.compaction" && !userMessageValid(message)) return `${at} is not a valid compaction message`;
		}
		if (entry.firstKeptId !== undefined && (kind !== "pi.compaction" || typeof entry.firstKeptId !== "string"))
			return `${at} has an invalid compaction head`;
		if (entry.edits === undefined) continue;
		if (!Array.isArray(entry.edits)) return `${at} has invalid context edits`;
		for (const edit of entry.edits) {
			const found = object(edit);
			if (found === undefined || typeof found.targetId !== "string" || found.targetId === "")
				return `${at} has a context edit without a target`;
			if (found.action === "replace" && !nativeMessageValid(found.message))
				return `${at} has a replacement edit without a valid message`;
			if (found.action !== "omit" && found.action !== "replace") return `${at} has an unknown context-edit action`;
		}
	}
	return undefined;
}

/** Reads plain and gzip-archived transcripts without modifying them. */
export async function readTranscript(path: string, agent: SessionAgent): Promise<ParsedTranscript> {
	const bytes = await readFile(path);
	const text = (path.endsWith(".gz") ? await gunzipAsync(bytes) : bytes).toString("utf8");
	return parseTranscript(text, agent);
}

type PreviewLine = { role: string; text: string; steps?: number };

/** What of a message is read: its words, and what its agent did between them. Thinking isn't kept, so it says nothing. */
function linesOf(message: Message): PreviewLine[] {
	if (message.role === "assistant")
		return message.content.flatMap((part): PreviewLine[] => {
			if (part.type === "text") return [{ role: "assistant", text: part.text }];
			return part.type === "toolCall" ? [{ role: "steps", text: `[tool: ${part.name}]`, steps: 1 }] : [];
		});
	if (message.role !== "toolResult" && message.role !== "user") return [];
	const { content } = message;
	const text =
		typeof content === "string"
			? content
			: content.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n\n");
	return [message.role === "user" ? { role: "user", text } : { role: "steps", text, steps: 0 }];
}

const PREVIEW_MAX = 20_000;

/** A bounded, presentation-oriented tail for the app; importing still uses the complete converted branch. */
export function transcriptPreview(
	parsed: ParsedTranscript,
	limit = 80,
): { messages: PreviewLine[]; truncated: boolean; warnings: string[] } {
	const messages: PreviewLine[] = [];
	for (const entry of parsed.entries) {
		const message = entry.model?.[0];
		const lines =
			entry.kind === "pi.compaction"
				? [{ role: "marker", text: "Context compacted" }]
				: message === undefined
					? []
					: linesOf(message);
		for (const line of lines) {
			if (line.text.trim() === "") continue;
			const last = messages.at(-1);
			// A run of steps is one line, so the bound counts what was said.
			if (last?.steps !== undefined && line.steps !== undefined) {
				last.steps += line.steps;
				last.text = `${last.text}\n\n${line.text}`.slice(0, PREVIEW_MAX);
			} else messages.push({ ...line, text: line.text.slice(0, PREVIEW_MAX) });
		}
	}
	return { messages: messages.slice(-limit), truncated: messages.length > limit, warnings: [...parsed.warnings] };
}
