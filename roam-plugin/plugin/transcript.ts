// A conversation's copy on disk: a pi session file (JSONL, format version 3), so nibble reads it like any pi session.

import { appendFile, mkdir, readdir, readFile, rename, stat, truncate } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { INPUT_ENTRY, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";

/** Where nibble looks for Pi Roam's sessions: one folder per session, one file per conversation. */
export function sessionsRoot(): string {
	return join(homedir(), ".nibble", "sessions", "roam");
}

type Line = { readonly type: "message"; readonly id: string; readonly timestamp: string; readonly message: unknown };

/**
 * What entry `entry` adds to the file. System prompts are left out: they are Pi Roam's own, and pi writes its own when
 * it forks a copy. A person's message keeps what they typed, without the sender block Pi Roam puts before it.
 *
 * Pi Roam numbers entries from 1 in every session, while pi's ids are unique everywhere and `nibble usage` counts each
 * id once. So a line's id starts with its conversation's, which it also keeps in a pi fork of the copy.
 */
function linesOf(conversation: string, entry: EntryRecord): Line[] {
	const messages = (entry.model ?? []).filter((message) => message.role !== "system");
	return messages.map((message, index) => {
		const typed = message.role === "user" && entry.kind === INPUT_ENTRY ? message.content : undefined;
		return {
			type: "message",
			// A later worker reads the last id back to know where this one left off: only an entry's last message has the
			// entry's own id, so an entry cut short by a crash shows.
			id: `${conversation}:${entry.id}${index === messages.length - 1 ? "" : `.${index}`}`,
			timestamp: new Date(message.timestamp).toISOString(),
			message: Array.isArray(typed) ? { ...message, content: saidParts(typed, entry) } : message,
		};
	});
}

/** One conversation's file, appended to as the conversation grows. */
export class Transcript {
	readonly #dir: string;
	readonly #id: string;
	#path: string | undefined;
	#parent: string | null = null;
	#through = 0;
	#size = 0;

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
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const name = (await readdir(dir)).find((file) => file.endsWith(`_${id}.jsonl`));
		if (name === undefined) return transcript;
		const path = join(dir, name);
		const bytes = await readFile(path);
		// A crash can leave half a line, or part of an entry, at the end: drop it, and the entry is written again.
		let end = bytes.lastIndexOf(0x0a) + 1;
		let last: { type: string; id: string } | undefined;
		while (end > 0) {
			const start = end < 2 ? 0 : bytes.lastIndexOf(0x0a, end - 2) + 1;
			last = JSON.parse(bytes.subarray(start, end).toString()) as { type: string; id: string };
			if (last.type !== "message" || !last.id.includes(".")) break;
			end = start;
		}
		if (end < bytes.length) await truncate(path, end);
		if (end === 0) return transcript;
		transcript.#path = path;
		transcript.#size = end;
		if (last?.type === "message") {
			transcript.#parent = last.id;
			transcript.#through = Number(last.id.slice(last.id.lastIndexOf(":") + 1));
		}
		return transcript;
	}

	/** Whether the file is still as this left it: a restored backup or a deletion changes it under an open worker. */
	async unchanged(): Promise<boolean> {
		if (this.#path === undefined) return true;
		const found = await stat(this.#path).catch((error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return undefined;
			throw error;
		});
		return found?.size === this.#size;
	}

	/** Sets the file aside (`.bak`, never deleted): its conversation went back to before what the file holds. */
	async startOver(): Promise<void> {
		if (this.#path !== undefined) await rename(this.#path, `${this.#path}.${Date.now()}.bak`);
		this.#path = undefined;
		this.#parent = null;
		this.#through = 0;
		this.#size = 0;
	}

	/** Appends `entries`, in order. The file is made at the first message, working in `cwd`. */
	async append(entries: readonly EntryRecord[], cwd: string): Promise<void> {
		const lines: string[] = [];
		let path = this.#path;
		let parent = this.#parent;
		for (const line of entries.flatMap((entry) => linesOf(this.#id, entry))) {
			if (path === undefined) {
				path = join(this.#dir, `${line.timestamp.replace(/[:.]/g, "-")}_${this.#id}.jsonl`);
				lines.push(JSON.stringify({ type: "session", version: 3, id: this.#id, timestamp: line.timestamp, cwd }));
			}
			lines.push(JSON.stringify({ ...line, parentId: parent }));
			parent = line.id;
		}
		if (path !== undefined && lines.length > 0) {
			const text = `${lines.join("\n")}\n`;
			await appendFile(path, text, { mode: 0o600 });
			this.#size += Buffer.byteLength(text);
		}
		this.#path = path;
		this.#parent = parent;
		this.#through = entries.at(-1)?.id ?? this.#through;
	}
}
