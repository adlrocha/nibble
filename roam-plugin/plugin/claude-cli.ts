// The only lifecycle boundary to Claude Code: its documented commands, run directly, never through a shell. No Anthropic
// credential, private job file, SDK or web endpoint crosses this module. What a person writes to a session that runs is
// typed into Claude's own interface: `claude attach` for a background session, its zellij pane for one in a terminal.
import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 4 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
/** How long `claude attach` may take to show its prompt. */
const ATTACH_MS = 15_000;
/** Claude takes a paste in before Enter sends it. */
const SETTLE_MS = 400;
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

const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/** Claude Code's commands. */
export class ClaudeCli {
	readonly #binary: string;

	constructor(binary = process.env.NIBBLE_CLAUDE_BIN ?? "claude") {
		this.#binary = binary;
	}

	async #run(args: readonly string[], cwd?: string): Promise<string> {
		return run(this.#binary, args, cwd);
	}

	async list(): Promise<NativeSession[]> {
		return parseRoster(await this.#run(["agents", "--json", "--all"]));
	}

	/** Starts a background session; its short id. */
	async start(cwd: string, prompt: string, choice: ClaudeChoice): Promise<string> {
		return startedId(await this.#run(["--bg", ...choiceArgs(choice), "--", prompt], cwd));
	}

	/** Goes on with a session that has no process; its short id, another one where Claude had to start a copy. */
	async resume(sessionId: string, cwd: string, prompt: string, choice: ClaudeChoice): Promise<string> {
		return startedId(await this.#run(["--bg", "--resume", sessionId, ...choiceArgs(choice), "--", prompt], cwd));
	}

	async stop(id: string): Promise<void> {
		await this.#run(["stop", id]);
	}

	/** Takes a session off Claude's list. Its transcript stays, and so does a worktree with work not committed. */
	async remove(id: string): Promise<void> {
		await this.#run(["rm", id]);
	}

	/**
	 * Writes `text` to a session that runs, and sends it. `false`: a dialog opened meanwhile, so nothing was sent; Enter
	 * would have answered it.
	 */
	async say(session: NativeSession, text: string): Promise<boolean> {
		const isFree = async () =>
			(await this.list()).some(
				(one) => one.sessionId === session.sessionId && one.pid !== undefined && !one.isAsking,
			);
		if (!(await isFree())) return false;
		return this.#type(session, [pasted(text), "\r"], isFree);
	}

	/** Ends what a session does now, as Escape does in its terminal. The session stays. */
	async interrupt(session: NativeSession): Promise<void> {
		await this.#type(session, ["\u001b"]);
	}

	/** Types `keys` one after the other, while `goesOn` between them; whether all were typed. */
	async #type(
		session: NativeSession,
		keys: readonly string[],
		goesOn: () => Promise<boolean> = async () => true,
	): Promise<boolean> {
		if (session.id !== undefined) return typeAttached(this.#binary, session.id, keys, goesOn);
		const pane = session.pid === undefined ? undefined : await paneOf(session.pid);
		if (pane === undefined)
			throw new Error(
				"This Claude session is open in a terminal outside zellij, where nothing can be typed from here. Run /bg in it, then send again.",
			);
		for (const [at, key] of keys.entries()) {
			if (at > 0) {
				await delay(SETTLE_MS);
				if (!(await goesOn())) return false;
			}
			const bytes = [...Buffer.from(key)].map(String);
			await run("zellij", ["--session", pane.session, "action", "write", "--pane-id", pane.id, ...bytes]);
		}
		return true;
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

/** The zellij pane a process runs in, as its environment says. */
async function paneOf(pid: number): Promise<{ readonly session: string; readonly id: string } | undefined> {
	const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
	const values = new Map(
		environment.split("\0").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
	);
	const session = values.get("ZELLIJ_SESSION_NAME");
	const id = values.get("ZELLIJ_PANE_ID");
	return session && id && /^\d+$/.test(id) ? { session, id: `terminal_${id}` } : undefined;
}

/** Types into `claude attach` on a terminal of its own (`script`), then lets go of it; the session goes on. */
async function typeAttached(
	binary: string,
	id: string,
	keys: readonly string[],
	goesOn: () => Promise<boolean>,
): Promise<boolean> {
	const command = `stty rows 40 cols 120; exec ${quoted(binary)} attach ${quoted(id)}`;
	const child = spawn("script", ["-qec", command, "/dev/null"], {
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
			if (at > 0 && !(await goesOn())) return false;
			child.stdin.write(key);
			await delay(SETTLE_MS);
		}
		if (ended) throw new Error(`Claude Code closed session ${id} while the message was typed.`);
		return true;
	} finally {
		child.kill("SIGTERM");
		await Promise.race([gone.catch(() => {}), delay(2000)]);
		if (!ended) child.kill("SIGKILL");
	}
}
