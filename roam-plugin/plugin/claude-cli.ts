// The only lifecycle boundary to Claude Code: documented CLI commands, invoked directly without a shell. No Anthropic
// credentials, private job files, SDK or web endpoints cross this module.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** A row from `claude agents --json --all` that has enough identity to appear in Pi. */
export type NativeSession = {
	readonly id: string;
	readonly sessionId: string;
	readonly cwd: string;
	readonly name: string;
	readonly state: string;
	readonly startedAt: number;
	readonly status?: string;
	readonly waitingFor?: string;
};

export type StartSession = {
	readonly sessionId: string;
	readonly cwd: string;
	readonly prompt: string;
	readonly name?: string;
};

/** Parses the documented roster, excluding interactive rows and incomplete background rows still awaiting a UUID. */
export function parseRoster(text: string): NativeSession[] {
	const value: unknown = JSON.parse(text);
	if (!Array.isArray(value)) throw new Error("Claude Code returned a roster that is not an array");
	return value.flatMap((row): NativeSession[] => {
		if (typeof row !== "object" || row === null) throw new Error("Claude Code returned an invalid roster row");
		const candidate = row as Record<string, unknown>;
		if (candidate.kind !== "background") return [];
		if (
			typeof candidate.id !== "string" ||
			typeof candidate.sessionId !== "string" ||
			typeof candidate.cwd !== "string" ||
			typeof candidate.state !== "string" ||
			typeof candidate.startedAt !== "number" ||
			!Number.isFinite(candidate.startedAt)
		) {
			return [];
		}
		return [
			{
				id: candidate.id,
				sessionId: candidate.sessionId,
				cwd: candidate.cwd,
				name: typeof candidate.name === "string" && candidate.name.trim() ? candidate.name : "Claude Code",
				state: candidate.state,
				startedAt: candidate.startedAt,
				...(typeof candidate.status === "string" ? { status: candidate.status } : {}),
				...(typeof candidate.waitingFor === "string" ? { waitingFor: candidate.waitingFor } : {}),
			},
		];
	});
}

/** A small injectable command runner, used by tests to prove argument boundaries without touching real sessions. */
export type ClaudeRunner = (args: readonly string[], cwd?: string) => Promise<string>;

async function run(binary: string, args: readonly string[], cwd?: string): Promise<string> {
	try {
		const { stdout } = await execFileAsync(binary, [...args], {
			cwd,
			encoding: "utf8",
			timeout: TIMEOUT_MS,
			maxBuffer: MAX_OUTPUT,
			windowsHide: true,
		});
		return stdout;
	} catch (error) {
		const detail =
			typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr).trim() : "";
		throw new Error(`Claude Code command failed${detail ? `: ${detail}` : ""}`, { cause: error });
	}
}

/** Native Claude Code lifecycle operations. Every operation reconciles through `list`, never private state files. */
export class ClaudeCli {
	readonly run: ClaudeRunner;

	constructor(binary = process.env.NIBBLE_CLAUDE_BIN ?? "claude", runner?: ClaudeRunner) {
		this.run = runner ?? ((args, cwd) => run(binary, args, cwd));
	}

	async list(): Promise<NativeSession[]> {
		return parseRoster(await this.run(["agents", "--json", "--all"]));
	}

	async start(session: StartSession): Promise<void> {
		await this.run(
			[
				"--bg",
				"--session-id",
				session.sessionId,
				...(session.name?.trim() ? ["--name", session.name.trim()] : []),
				"--",
				session.prompt,
			],
			session.cwd,
		);
	}

	async resume(session: Pick<NativeSession, "sessionId" | "cwd">, prompt: string): Promise<void> {
		await this.run(["--bg", "--resume", session.sessionId, "--", prompt], session.cwd);
	}

	async stop(session: Pick<NativeSession, "id">): Promise<void> {
		await this.run(["stop", session.id]);
	}
}
