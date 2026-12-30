// A conversation's copy on disk: a pi session file (JSONL, format version 3), so nibble reads it like any pi session.

import { appendFile, mkdir, readdir, readFile, rename, rm, stat, truncate } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { INPUT_ENTRY, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";

/** Where nibble looks for Pi Roam's sessions: one folder per session, one file per conversation. */
export function sessionsRoot(): string {
	return join(homedir(), ".nibble", "sessions", "roam");
}

type Message = NonNullable<EntryRecord["model"]>[number];

/** A line of the file before it has its id. */
type Draft =
	| { readonly type: "message"; readonly message: Message }
	| {
			readonly type: "context_edit";
			readonly targetId: string;
			readonly replacement: { readonly content: unknown } | null;
	  }
	| { readonly type: "compaction"; readonly summary: string; readonly firstKeptEntryId: string | undefined };

/** What the file remembers of a line: which entry it is from. */
type Known = { readonly id: string; readonly entry: number; readonly type: string };

/** The entry a line's id names: `<conversation>:<entry>`, with `.<n>` after it on all but the entry's last line. */
const entryOf = (id: string): number => Number.parseInt(id.slice(id.lastIndexOf(":") + 1), 10);

const replacementOf = (message: Message | undefined) => (message === undefined ? null : { content: message.content });

/** A summary without the introduction and tags Pi Roam puts around it: pi adds its own. */
const bareSummary = (text: string): string => /^[^\n]*\n\n<summary>\n([\s\S]*)\n<\/summary>$/.exec(text)?.[1] ?? text;

const textOf = (messages: readonly Message[]): string =>
	messages
		.flatMap(({ content }) =>
			typeof content === "string" ? [content] : content.flatMap((part) => (part.type === "text" ? [part.text] : [])),
		)
		.join("\n");

/**
 * What entry `entry` adds to the file, after the lines in `before`. System prompts are left out: they are Pi Roam's own,
 * and pi writes its own when it forks a copy. A person's message keeps what they typed, without the sender block Pi Roam
 * puts before it. What a compaction, a reset or an edit takes out of the model's context stays in the file, and pi's own
 * records for it say so, so a pi fork goes on with the same context.
 */
function draftsOf(entry: EntryRecord, before: readonly Known[]): Draft[] {
	const edits = (entry.edits ?? []).flatMap((edit) => {
		const messages = edit.action === "replace" ? edit.messages.filter((message) => message.role !== "system") : [];
		return before
			.filter((line) => line.entry === edit.target && line.type === "message")
			.map(
				({ id }, index): Draft => ({
					type: "context_edit",
					targetId: id,
					replacement: replacementOf(messages[index]),
				}),
			);
	});
	const messages = (entry.model ?? []).filter((message) => message.role !== "system");
	if (entry.head !== undefined) {
		const from = entry.head;
		const kept = before.find((line) => line.type === "message" && line.entry >= from);
		const summary =
			bareSummary(textOf(messages)) || "The conversation was reset here: nothing before this point is in context.";
		return [...edits, { type: "compaction", summary, firstKeptEntryId: kept?.id }];
	}
	return [
		...edits,
		...messages.map((message): Draft => {
			const typed = message.role === "user" && entry.kind === INPUT_ENTRY ? message.content : undefined;
			return {
				type: "message",
				message: Array.isArray(typed) ? ({ ...message, content: saidParts(typed, entry) } as Message) : message,
			};
		}),
	];
}

/** The records of `bytes` that parse, each with where it ends. */
function recordsOf(bytes: Buffer): { readonly end: number; readonly id: string; readonly type: string }[] {
	const records = [];
	for (let start = 0; start < bytes.length; ) {
		const newline = bytes.indexOf(0x0a, start);
		if (newline < 0) break;
		try {
			const { id, type } = JSON.parse(bytes.toString("utf8", start, newline));
			if (typeof id === "string" && typeof type === "string") records.push({ end: newline + 1, id, type });
		} catch (error) {
			if (!(error instanceof SyntaxError)) throw error;
		}
		start = newline + 1;
	}
	return records;
}

/** What changes when anything else writes or replaces the file, even with one of the same size; `undefined` without a file. */
async function stampOf(path: string): Promise<string | undefined> {
	const found = await stat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	return found && `${found.ino} ${found.size} ${found.mtimeMs}`;
}

/** One conversation's file, appended to as the conversation grows. */
export class Transcript {
	readonly #dir: string;
	readonly #id: string;
	#path: string | undefined;
	#lines: readonly Known[] = [];
	#through = 0;
	/** The file as this left it; see `stampOf`. */
	#stamp: string | undefined;

	private constructor(dir: string, id: string) {
		this.#dir = dir;
		this.#id = id;
	}

	/** The last entry the file accounts for. */
	get through(): number {
		return this.#through;
	}

	/** Opens the file of conversation `id` in `dir`, picking up where an earlier worker stopped. */
	static async open(dir: string, id: string): Promise<Transcript> {
		const transcript = new Transcript(dir, id);
		const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
			// Made with the first line: a conversation that is never copied leaves no folder.
			if (error.code === "ENOENT") return [];
			throw error;
		});
		const name = files.find((file) => file.endsWith(`_${id}.jsonl`));
		if (name === undefined) return transcript;
		const path = join(dir, name);
		const bytes = await readFile(path);
		// A crash can leave half a line, or part of an entry, at the end: drop it, and the entry is written again.
		const records = recordsOf(bytes);
		while (records.at(-1)?.id.includes(".")) records.pop();
		const end = records.at(-1)?.end ?? 0;
		if (end === 0) {
			// Nothing in it is usable, and nibble would list it as a session of its own.
			await rm(path);
			return transcript;
		}
		if (end < bytes.length) await truncate(path, end);
		transcript.#path = path;
		transcript.#stamp = await stampOf(path);
		transcript.#lines = records
			.filter(({ type }) => type !== "session")
			.map(({ id, type }) => ({ id, type, entry: entryOf(id) }));
		transcript.#through = transcript.#lines.at(-1)?.entry ?? 0;
		return transcript;
	}

	/**
	 * Whether the file is still as this left it: a restored backup or a deletion changes it under an open worker. Without
	 * a file yet, one may have been restored since, so look again.
	 */
	async unchanged(): Promise<boolean> {
		if (this.#path === undefined) return false;
		return (await stampOf(this.#path)) === this.#stamp;
	}

	/** Sets the file aside (`.bak`, never deleted): its conversation went back to before what the file holds. */
	async startOver(): Promise<void> {
		if (this.#path !== undefined) await rename(this.#path, `${this.#path}.${Date.now()}.bak`);
		this.#path = undefined;
		this.#lines = [];
		this.#through = 0;
		this.#stamp = undefined;
	}

	/** Appends `entries`, in order. The file is made at the first message, working in `cwd`. */
	async append(entries: readonly EntryRecord[], cwd: string): Promise<void> {
		const text: string[] = [];
		let path = this.#path;
		const lines = [...this.#lines];
		for (const entry of entries) {
			const drafts = draftsOf(entry, lines);
			for (const [index, draft] of drafts.entries()) {
				// Pi Roam numbers entries from 1 in every session, while pi's ids are unique everywhere and `nibble usage` counts
				// each id once. So an id starts with its conversation's, which it also keeps in a pi fork of the copy. A later
				// worker reads the last id back to know where this one left off: only an entry's last line has the entry's own id,
				// so an entry cut short by a crash shows.
				const id = `${this.#id}:${entry.id}${index === drafts.length - 1 ? "" : `.${index}`}`;
				const said = draft.type === "message" ? draft.message : entry.model?.[0];
				const timestamp = new Date(said?.timestamp ?? Date.now()).toISOString();
				if (path === undefined) {
					path = join(this.#dir, `${timestamp.replace(/[:.]/g, "-")}_${this.#id}.jsonl`);
					text.push(JSON.stringify({ type: "session", version: 3, id: this.#id, timestamp, cwd }));
				}
				text.push(
					JSON.stringify({
						id,
						parentId: lines.at(-1)?.id ?? null,
						timestamp,
						...draft,
						// A compaction that keeps nothing from before it names itself.
						...(draft.type === "compaction"
							? { firstKeptEntryId: draft.firstKeptEntryId ?? id, tokensBefore: 0 }
							: {}),
					}),
				);
				lines.push({ id, entry: entry.id, type: draft.type });
			}
		}
		if (path !== undefined && text.length > 0) {
			const added = `${text.join("\n")}\n`;
			await mkdir(this.#dir, { recursive: true, mode: 0o700 });
			await appendFile(path, added, { mode: 0o600 });
			this.#stamp = await stampOf(path);
		}
		this.#path = path;
		this.#lines = lines;
		this.#through = entries.at(-1)?.id ?? this.#through;
	}
}
