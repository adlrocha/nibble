// The trusted process boundary to nibble's own session discovery, ranking and task-to-host-repo mapping.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SessionAgent } from "./recovery-contract.ts";

const execFileAsync = promisify(execFile);
const MAX_SEARCH_OUTPUT = 16 * 1024 * 1024;
const MAX_INFO_OUTPUT = 1024 * 1024;

/** The authoritative source details returned by `nibble session info --json`. */
export type NibbleSessionRecord = {
	readonly agent: SessionAgent;
	readonly sessionId: string;
	readonly title: string;
	readonly summary: string;
	readonly workspace: string | null;
	readonly hostWorkspace: string | null;
	readonly path: string;
	readonly updatedAt: string | null;
	readonly sizeBytes: number;
	readonly matches?: { readonly summary: boolean; readonly title: boolean; readonly bodyCount: number };
};

export type NibbleRunner = (args: readonly string[], maxBuffer: number, timeout: number) => Promise<string>;

async function run(binary: string, args: readonly string[], maxBuffer: number, timeout: number): Promise<string> {
	try {
		const { stdout } = await execFileAsync(binary, [...args], {
			encoding: "utf8",
			timeout,
			maxBuffer,
			windowsHide: true,
			env: { ...process.env, PAGER: "cat" },
		});
		return stdout;
	} catch (error) {
		const detail =
			typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr).trim() : "";
		throw new Error(`nibble session command failed${detail ? `: ${detail}` : ""}`, { cause: error });
	}
}

function object(value: unknown, label: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error(`${label} is not an object`);
	return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
	if (typeof value !== "string") throw new Error(`nibble returned no string for ${field}`);
	return value;
}

function optionalText(value: unknown, field: string): string | null {
	if (value === null) return null;
	return text(value, field);
}

function agent(value: unknown): SessionAgent {
	if (value === "claude" || value === "pi" || value === "omp" || value === "roam") return value;
	throw new Error(`nibble returned unsupported session agent ${String(value)}`);
}

/** Validates the CLI's JSON instead of trusting data crossing a process boundary. */
export function parseSession(value: unknown): NibbleSessionRecord {
	const row = object(value, "nibble session");
	const sizeBytes = row.size_bytes;
	if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0)
		throw new Error("nibble returned an invalid session size");
	const found = row.matches;
	const matches =
		found === undefined
			? undefined
			: (() => {
					const match = object(found, "nibble session matches");
					const bodyCount = match.body_count;
					if (
						typeof match.summary !== "boolean" ||
						typeof match.title !== "boolean" ||
						typeof bodyCount !== "number" ||
						!Number.isSafeInteger(bodyCount) ||
						bodyCount < 0
					)
						throw new Error("nibble returned invalid search matches");
					return { summary: match.summary, title: match.title, bodyCount };
				})();
	return {
		agent: agent(row.agent),
		sessionId: text(row.session_id, "session_id"),
		title: text(row.title, "title"),
		summary: text(row.summary, "summary"),
		workspace: optionalText(row.workspace, "workspace"),
		hostWorkspace: optionalText(row.host_workspace, "host_workspace"),
		path: text(row.path, "path"),
		updatedAt: optionalText(row.updated_at, "updated_at"),
		sizeBytes,
		...(matches === undefined ? {} : { matches }),
	};
}

export function parseSearch(value: string): NibbleSessionRecord[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) throw new Error("nibble search did not return an array");
	return parsed.map(parseSession);
}

/** Nibble CLI access with an injectable runner for argument- and error-boundary tests. */
export class NibbleCli {
	readonly #run: NibbleRunner;

	constructor(binary = process.env.NIBBLE_BIN ?? "nibble", runner?: NibbleRunner) {
		this.#run = runner ?? ((args, maxBuffer, timeout) => run(binary, args, maxBuffer, timeout));
	}

	async search(query: string, limit: number): Promise<NibbleSessionRecord[]> {
		const terms = query.trim().split(/\s+/).filter(Boolean);
		const output = await this.#run(
			["session", "search", "--json", "--limit", String(limit), ...(terms.length === 0 ? [] : ["--", ...terms])],
			MAX_SEARCH_OUTPUT,
			120_000,
		);
		return parseSearch(output);
	}

	async info(sessionId: string): Promise<NibbleSessionRecord> {
		const output = await this.#run(["session", "info", "--json", sessionId], MAX_INFO_OUTPUT, 15_000);
		return parseSession(JSON.parse(output));
	}
}
