// The only lifecycle boundary to Claude Code: its documented commands, run directly, never through a shell. No Anthropic
// credential, private job file, SDK or web endpoint crosses this module. What a person writes to a session that runs is
// typed into Claude's own interface: `claude attach` for a background session, its zellij pane for one in a terminal.
import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { FolderRefused, isRefusal } from "./claude-folder.ts";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
/** How long `claude attach` may take to show its prompt. */
const ATTACH_MS = 15_000;
/** Claude takes a paste in before Enter sends it. */
const SETTLE_MS = 400;
/** Linux takes no single argument over 128 KiB. */
export const ARGUMENT_MAX = 120_000;
/** No terminal somebody works in wraps earlier than this. */
const ROW = 40;
const CLEARING_MAX = 60;
const PASTE_READY = "\u001b[?2004h";

/** A row of `claude agents --json --all`. */
export type NativeSession = {
	readonly sessionId: string;
	readonly cwd: string;
	readonly name: string;
	readonly startedAt: number;
	/** A background session's short id; a session in a terminal has none. */
	readonly id?: string;
	/** Its process, while it has one. */
	readonly pid?: number;
	/** Whether a turn is under way, or waits for a person. */
	readonly isWorking: boolean;
	/** Whether a dialog is open in it: what is typed then would answer that. */
	readonly isAsking: boolean;
	readonly state: string;
};

/** Parses the documented roster; a row still without its session id is left out until it has one. */
export function parseRoster(text: string): NativeSession[] {
	const value: unknown = JSON.parse(text);
	if (!Array.isArray(value)) throw new Error("Claude Code returned a roster that is not an array");
	return value.flatMap((row): NativeSession[] => {
		if (typeof row !== "object" || row === null) throw new Error("Claude Code returned an invalid roster row");
		const { sessionId, cwd, name, startedAt, id, pid, state, status, waitingFor } = row as Record<string, unknown>;
		if (typeof sessionId !== "string" || typeof cwd !== "string") return [];
		if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return [];
		return [
			{
				sessionId,
				cwd,
				startedAt,
				name: typeof name === "string" && name.trim() !== "" ? name.trim() : "Claude Code",
				...(typeof id === "string" ? { id } : {}),
				...(typeof pid === "number" ? { pid } : {}),
				// "blocked" with nothing open is a question in Claude's words: its turn is over and it takes a message.
				isWorking:
					status === "busy" ||
					status === "waiting" ||
					waitingFor !== undefined ||
					(state === "working" && pid !== undefined),
				isAsking: status === "waiting" || waitingFor !== undefined,
				state: typeof state === "string" ? state : "",
			},
		];
	});
}

/** What a session is started with; empty: as Claude Code is set. */
export type ClaudeChoice = { readonly model: string; readonly effort: string; readonly permissions: string };

const choiceArgs = ({ model, effort, permissions }: ClaudeChoice): string[] => [
	...(model === "" ? [] : ["--model", model]),
	...(effort === "" ? [] : ["--effort", effort]),
	...(permissions === "" ? [] : ["--permission-mode", permissions]),
];

/** The short id in what `claude --bg` prints: "backgrounded · 389e2384 · name". */
export function startedId(output: string): string {
	const id = /backgrounded\s+·\s+([0-9a-z-]+)/i.exec(output)?.[1];
	if (id === undefined) throw new Error(`Claude Code did not say which session it started: ${output.slice(0, 500)}`);
	return id;
}

/** `text` as a terminal's paste, so its line breaks don't send it and nothing in it is read as a key. */
export function pasted(text: string): string {
	const plain = [...text.replaceAll("\r\n", "\n")]
		.filter(
			(char) =>
				char === "\n" ||
				char === "\t" ||
				(char >= " " && char !== "\u007f" && !(char >= "\u0080" && char <= "\u009f")),
		)
		.join("");
	return `\u001b[200~${plain}\u001b[201~`;
}

/**
 * Takes `draft` out of Claude's input again: Ctrl-U clears one row as the terminal wraps it, then its break. Claude shows
 * a long paste as one placeholder, which one key clears, and takes hundreds of keys at once for no key at all.
 */
export const clearing = (draft: string): string => {
	const keys = draft.split("\n").reduce((sum, row) => sum + 2 * (1 + Math.ceil(row.length / ROW)), 1);
	return "\u0015".repeat(Math.min(keys, CLEARING_MAX));
};

/** Whether a message was sent, and what is left of it in Claude's input otherwise. */
export type Said = { readonly isSent: boolean; readonly draft: string };

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/** Claude Code's commands. */
export class ClaudeCli {
	readonly #binary: string;

	constructor(binary = process.env.NIBBLE_CLAUDE_BIN ?? "claude") {
		this.#binary = binary;
	}

	/** A start's or resume's arguments, its message last. */
	#withPrompt(args: readonly string[], prompt: string, cwd: string): Promise<string> {
		if (Buffer.byteLength(prompt) > ARGUMENT_MAX)
			throw new Error("This message is too long to start Claude Code with. Put it in a file and name the file.");
		return this.#run([...args, "--", prompt], cwd);
	}

	async #run(args: readonly string[], cwd?: string): Promise<string> {
		return run(this.#binary, args, cwd);
	}

	async list(): Promise<NativeSession[]> {
		return parseRoster(await this.#run(["agents", "--json", "--all"]));
	}

	/** Starts a background session; its short id. Fails with `FolderRefused` where Claude doesn't work in `cwd`. */
	async start(cwd: string, prompt: string, choice: ClaudeChoice): Promise<string> {
		try {
			return startedId(await this.#withPrompt(["--bg", ...choiceArgs(choice)], prompt, cwd));
		} catch (error) {
			throw error instanceof Error && isRefusal(error.message) ? new FolderRefused(error.message) : error;
		}
	}

	/**
	 * Goes on with a session that has no process. It belongs to its folder: where Claude refuses that one, its own words
	 * say what to do, and another folder wouldn't help. Its short id, another one where Claude had to start a copy.
	 */
	async resume(sessionId: string, cwd: string, prompt: string, choice: ClaudeChoice): Promise<string> {
		return startedId(await this.#withPrompt(["--bg", "--resume", sessionId, ...choiceArgs(choice)], prompt, cwd));
	}

	async stop(id: string): Promise<void> {
		await this.#run(["stop", id]);
	}

	/** Takes a session off Claude's list. Its transcript stays, and so does a worktree with work not committed. */
	async remove(id: string): Promise<void> {
		await this.#run(["rm", id]);
	}

	/**
	 * Writes `text` to a session that runs, and sends it. It stops before Enter where a dialog opened meanwhile, which
	 * Enter would answer, or where `isWanted` says no. What it wrote then stays in Claude's input: `draft` names it, and
	 * is taken out before anything else is written.
	 */
	async say(session: NativeSession, text: string, draft: string, isWanted: () => boolean): Promise<Said> {
		const isFree = async () =>
			isWanted() &&
			(await this.list()).some(
				(one) => one.sessionId === session.sessionId && one.pid !== undefined && !one.isAsking,
			);
		if (!(await isFree())) return { isSent: false, draft };
		const clear = draft === "" ? [] : [clearing(draft)];
		const typed = await this.#type(session, [...clear, pasted(text), "\r"], isFree);
		if (typed > clear.length + 1) return { isSent: true, draft: "" };
		return { isSent: false, draft: typed > clear.length ? text : typed > 0 ? "" : draft };
	}

	/** Takes an unsent `draft` out of a session's input. */
	async clear(session: NativeSession, draft: string): Promise<void> {
		await this.#type(session, [clearing(draft)]);
	}

	/** Ends what a session does now, as Escape does in its terminal. The session stays. */
	async interrupt(session: NativeSession): Promise<void> {
		await this.#type(session, ["\u001b"]);
	}

	/** Types `keys` one after the other, while `goesOn` before each; how many were typed. */
	async #type(
		session: NativeSession,
		keys: readonly string[],
		goesOn: () => Promise<boolean> = async () => true,
	): Promise<number> {
		if (session.id !== undefined) return typeAttached(this.#binary, session.id, keys, goesOn);
		const pane = session.pid === undefined ? undefined : await paneOf(session.pid);
		if (pane === undefined)
			throw new Error(
				"This Claude session is open in a terminal where nothing can be typed from here: that takes zellij on Linux. Run /bg in it, then send again.",
			);
		for (const [at, key] of keys.entries()) {
			if (at > 0) await delay(SETTLE_MS);
			if (!(await goesOn())) return at;
			const bytes = [...Buffer.from(key)].map(String);
			await run("zellij", ["--session", pane.session, "action", "write", "--pane-id", pane.id, ...bytes]);
		}
		return keys.length;
	}
}

async function run(binary: string, args: readonly string[], cwd?: string): Promise<string> {
	try {
		const options = { cwd, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: MAX_OUTPUT } as const;
		return (await execFileAsync(binary, [...args], options)).stdout;
	} catch (error) {
		const said = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr).trim() : "";
		throw new Error(said || `${binary} ${args[0] ?? ""} failed: ${String(error)}`, { cause: error });
	}
}

/**
 * The zellij pane a process runs in, as its environment says; only Linux tells (`/proc`). A terminal window opened from a pane has the same
 * environment, so the process must also be on the terminal of what zellij runs in that pane.
 */
async function paneOf(pid: number): Promise<{ readonly session: string; readonly id: string } | undefined> {
	const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
	const values = new Map(
		environment.split("\0").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
	);
	const session = values.get("ZELLIJ_SESSION_NAME");
	const id = values.get("ZELLIJ_PANE_ID");
	if (!session || !id || !/^\d+$/.test(id)) return undefined;
	const own = await processOf(pid);
	for (let at = own; at !== undefined && at.parent > 1; ) {
		const parent = await processOf(at.parent);
		if (parent?.name === "zellij")
			return at.terminal === own?.terminal ? { session, id: `terminal_${id}` } : undefined;
		at = parent;
	}
	return undefined;
}

/** A process's name, parent and terminal: "pid (name) state parent group session terminal …". */
async function processOf(pid: number) {
	const [, name, rest] =
		/^\d+ \((.*)\) (.*)$/s.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "")) ?? [];
	if (name === undefined || rest === undefined) return undefined;
	const [, parent, , , terminal] = rest.split(" ");
	return { name, parent: Number(parent), terminal };
}

/** What `script` is given to run `command` on a terminal: util-linux and BSD (a Mac) differ. */
export const scriptArgs = (command: string, platform: string = process.platform): string[] =>
	platform === "linux" ? ["-qec", command, "/dev/null"] : ["-q", "/dev/null", "sh", "-c", command];

/** Types into `claude attach` on a terminal of its own (`script`), then lets go of it; the session goes on. */
async function typeAttached(
	binary: string,
	id: string,
	keys: readonly string[],
	goesOn: () => Promise<boolean>,
): Promise<number> {
	const command = `stty rows 40 cols 120; exec ${quoted(binary)} attach ${quoted(id)}`;
	const child = spawn("script", scriptArgs(command), {
		stdio: ["pipe", "pipe", "ignore"],
		env: { ...process.env, TERM: "xterm-256color" },
	});
	let seen = "";
	let ended = false;
	child.stdout.on("data", (bytes: Buffer) => {
		seen = (seen + bytes.toString("latin1")).slice(-20_000);
	});
	child.stdin.on("error", () => {});
	const gone = new Promise<void>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", () => {
			ended = true;
			resolve();
		});
	});
	gone.catch(() => {});
	try {
		const until = Date.now() + ATTACH_MS;
		while (!seen.includes(PASTE_READY)) {
			if (ended || Date.now() > until) throw new Error(`Claude Code did not open session ${id} to type in.`);
			await Promise.race([delay(50), gone]);
		}
		await delay(SETTLE_MS);
		for (const [at, key] of keys.entries()) {
			if (!(await goesOn())) return at;
			child.stdin.write(key);
			await delay(SETTLE_MS);
		}
		if (ended) throw new Error(`Claude Code closed session ${id} while the message was typed.`);
		return keys.length;
	} finally {
		child.kill("SIGTERM");
		await Promise.race([gone.catch(() => {}), delay(2000)]);
		if (!ended) child.kill("SIGKILL");
	}
}
