// Claude Code's own transcript as a stream of events, read as it grows. Read-only and tolerant of record types it does
// not know; a position in it is a byte offset, since Claude only ever appends.
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The most read in one go, so a long history never sits in memory twice. */
const CHUNK = 8 * 1024 * 1024;

export type ClaudeEvent =
	/** Something Claude was given that starts or steers a turn; `byPerson` is false for a background task's report. */
	| { readonly kind: "prompt"; readonly id: string; readonly text: string; readonly byPerson: boolean }
	| { readonly kind: "text" | "thinking"; readonly text: string }
	| { readonly kind: "tool"; readonly id: string; readonly name: string; readonly input: unknown }
	| { readonly kind: "result"; readonly tool: string; readonly text: string; readonly isError: boolean }
	| { readonly kind: "usage"; readonly tokens: number }
	/** The turn is over. */
	| { readonly kind: "end" };

/** An event, when it was, and where its record ends in the file. */
export type LoggedEvent = { readonly event: ClaudeEvent; readonly at: number; readonly to: number };

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The words of a message's content, its pictures and other blocks left out. */
function wordsOf(content: unknown): string {
	if (typeof content === "string") return content;
	return list(content)
		.flatMap((block) => (block.type === "text" ? [string(block.text)] : []))
		.join("\n");
}

/** What Claude Code writes about itself in a user record: its commands' output and reminders, no one's message. */
const OWN_WORDS = /^\s*<(?:system-reminder|local-command-[a-z]+|command-(?:name|message|args)|tools-used-[a-z-]+)>/;
const INTERRUPTED = /^\[Request interrupted by user/;

function promptOf(id: string, text: string, origin: unknown): ClaudeEvent[] {
	const kind = string(object(origin).kind);
	if (/^\s*<task-notification>/.test(text)) {
		const summary = /<summary>([\s\S]*?)<\/summary>/.exec(text)?.[1]?.trim();
		return [{ kind: "prompt", id, text: summary || "A background task reported back.", byPerson: false }];
	}
	const command = /<command-name>\s*(\/[^<\s]+)\s*<\/command-name>/.exec(text)?.[1];
	if (command !== undefined) {
		const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() ?? "";
		return [{ kind: "prompt", id, text: `${command} ${args}`.trim(), byPerson: true }];
	}
	if (text.trim() === "" || OWN_WORDS.test(text)) return [];
	return [{ kind: "prompt", id, text, byPerson: kind === "" || kind === "human" }];
}

/** What one record of the transcript says; nothing for a kind it does not know. */
export function eventsOf(value: unknown): ClaudeEvent[] {
	const record = object(value);
	// A subagent's own steps are its tool call's business.
	if (record.isSidechain === true) return [];
	const id = string(record.uuid);
	const message = object(record.message);
	if (record.type === "system") return record.subtype === "turn_duration" ? [{ kind: "end" }] : [];
	if (record.type === "attachment") {
		// What was sent while Claude worked.
		const queued = object(record.attachment);
		if (queued.type !== "queued_command" || queued.isMeta === true) return [];
		return promptOf(string(queued.source_uuid) || id, wordsOf(queued.prompt), queued.origin);
	}
	if (record.type === "user") {
		if (record.isMeta === true || record.isCompactSummary === true) return [];
		const results = list(message.content).flatMap((block): ClaudeEvent[] =>
			block.type === "tool_result"
				? [
						{
							kind: "result",
							tool: string(block.tool_use_id),
							text: wordsOf(block.content),
							isError: block.is_error === true,
						},
					]
				: [],
		);
		const text = wordsOf(message.content);
		if (INTERRUPTED.test(text)) return [...results, { kind: "end" }];
		return results.length > 0 ? results : promptOf(id, text, record.origin);
	}
	if (record.type !== "assistant") return [];
	const usage = object(message.usage);
	const tokens =
		count(usage.input_tokens) +
		count(usage.cache_read_input_tokens) +
		count(usage.cache_creation_input_tokens) +
		count(usage.output_tokens);
	return [
		...(tokens > 0 ? [{ kind: "usage" as const, tokens }] : []),
		...list(message.content).flatMap((block): ClaudeEvent[] => {
			if (block.type === "text" && string(block.text) !== "") return [{ kind: "text", text: string(block.text) }];
			if (block.type === "thinking" && string(block.thinking) !== "")
				return [{ kind: "thinking", text: string(block.thinking) }];
			if (block.type === "tool_use" && string(block.id) !== "")
				return [{ kind: "tool", id: string(block.id), name: string(block.name), input: block.input }];
			return [];
		}),
	];
}

/** The transcript of a session, wherever Claude keeps it; `undefined` before Claude wrote any. */
export async function logPath(sessionId: string): Promise<string | undefined> {
	if (!/^[a-f0-9-]{36}$/i.test(sessionId)) return undefined;
	const projects = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects");
	const folders = await readdir(projects).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return [];
		throw error;
	});
	const found = await Promise.all(
		folders.map(async (folder) => {
			const path = join(projects, folder, `${sessionId}.jsonl`);
			const info = await stat(path).catch(() => undefined);
			return info?.isFile() ? { path, at: info.mtimeMs } : undefined;
		}),
	);
	return found.filter((one) => one !== undefined).sort((a, b) => b.at - a.at)[0]?.path;
}

/** How long the transcript is by now, in bytes; 0 before there is one. */
export async function logSize(sessionId: string): Promise<number> {
	const path = await logPath(sessionId);
	return path === undefined ? 0 : (await stat(path)).size;
}

/** Reads a session's transcript from `offset` on, whole records only. */
export class ClaudeLog {
	readonly sessionId: string;
	offset: number;
	#path: string | undefined;
	/** The read under way. */
	#reading: Promise<unknown> = Promise.resolve();

	constructor(sessionId: string, offset = 0) {
		this.sessionId = sessionId;
		this.offset = offset;
	}

	/**
	 * What was written since the last read. One read at a time: the steps Claude runs at once share this log, and two
	 * reads from the same offset would both move it on, past records nobody has read.
	 */
	read(): Promise<LoggedEvent[]> {
		const read = this.#reading.then(() => this.#read());
		this.#reading = read.catch(() => {});
		return read;
	}

	async #read(): Promise<LoggedEvent[]> {
		this.#path ??= await logPath(this.sessionId);
		if (this.#path === undefined) return [];
		const file = await open(this.#path, "r").catch((error: NodeJS.ErrnoException) => {
			// Claude moves a transcript when the session moves to a worktree.
			this.#path = undefined;
			if (error.code === "ENOENT") return undefined;
			throw error;
		});
		if (file === undefined) return [];
		try {
			const events: LoggedEvent[] = [];
			const { size } = await file.stat();
			let length = CHUNK;
			while (this.offset < size) {
				const buffer = Buffer.alloc(Math.min(length, size - this.offset));
				const { bytesRead } = await file.read(buffer, 0, buffer.length, this.offset);
				const end = buffer.subarray(0, bytesRead).lastIndexOf(10);
				if (end < 0) {
					// One record longer than what was read: read more of it, or wait for its end.
					if (this.offset + bytesRead >= size) break;
					length *= 2;
					continue;
				}
				let start = 0;
				while (start <= end) {
					const stop = buffer.indexOf(10, start);
					const to = this.offset + stop + 1;
					for (const one of parsed(buffer.toString("utf8", start, stop))) events.push({ ...one, to });
					start = stop + 1;
				}
				this.offset += end + 1;
			}
			return events;
		} finally {
			await file.close();
		}
	}
}

function parsed(line: string): Omit<LoggedEvent, "to">[] {
	if (line.trim() === "") return [];
	try {
		const record: unknown = JSON.parse(line);
		const at = Date.parse(string(object(record).timestamp)) || 0;
		return eventsOf(record).map((event) => ({ event, at }));
	} catch (error) {
		if (error instanceof SyntaxError) return [];
		throw error;
	}
}
