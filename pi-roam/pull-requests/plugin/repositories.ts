// Which GitHub repositories the owner works in: the folders of nibble's sessions, whatever agent ran there, each
// worktree counted as its repository.
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { Turns } from "./reads.ts";

const execFileAsync = promisify(execFile);
/** More sessions than 90 days hold. */
const SESSIONS = 5_000;
/** Folders looked at together; each runs git twice. */
const AT_ONCE = 8;

/** Runs a program and answers what it printed. */
export type Runner = (program: string, args: readonly string[]) => Promise<string>;

const runProgram: Runner = async (program, args) => {
	const { stdout } = await execFileAsync(program, [...args], {
		encoding: "utf8",
		timeout: 60_000,
		maxBuffer: 64 * 1024 * 1024,
		windowsHide: true,
	});
	return stdout;
};

/** A repository on GitHub and its main checkout. */
export type Found = { readonly repository: string; readonly folder: string };
/** One sessions worked in, and when last (milliseconds). */
export type Used = Found & { readonly at: number };

/** `owner/name` of a GitHub remote, or nothing for another host. */
export function githubName(url: string): string | undefined {
	const found =
		/^(?:(?:https?|ssh|git):\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|[^@/]+@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
			url.trim(),
		);
	return found === null ? undefined : `${found[1]}/${found[2]}`;
}

/** Folders of the sessions in `json` (`nibble session search --json`) touched since `since`, each with its last use. */
export function foldersOf(json: string, since: number): Map<string, number> {
	const sessions: unknown = JSON.parse(json);
	if (!Array.isArray(sessions)) throw new Error("nibble's session search did not answer with a list");
	const used = sessions.flatMap((session: { host_workspace?: unknown; updated_at?: unknown }) => {
		const { host_workspace: folder, updated_at: updated } = session;
		if (typeof folder !== "string" || !isAbsolute(folder) || typeof updated !== "string") return [];
		const at = Date.parse(updated);
		return at >= since ? [{ folder, at }] : [];
	});
	const last = new Map<string, number>();
	for (const { folder, at } of used) last.set(folder, Math.max(at, last.get(folder) ?? 0));
	return last;
}

/** The checkout of `folder`'s repository that has `branch`, from `git worktree list --porcelain`. */
export function worktreeOn(porcelain: string, branch: string): string | undefined {
	for (const block of porcelain.split("\n\n")) {
		const lines = block.split("\n");
		if (!lines.includes(`branch refs/heads/${branch}`)) continue;
		const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
		if (path !== undefined) return path;
	}
	return undefined;
}

/** The nearest folder of `folder` that is still there: a removed worktree leads to what held it. */
async function standing(folder: string): Promise<string | undefined> {
	for (let at = folder; ; at = dirname(at)) {
		if (
			await stat(at).then(
				(one) => one.isDirectory(),
				() => false,
			)
		)
			return at;
		if (dirname(at) === at) return undefined;
	}
}

/** Finds repositories through nibble and git. */
export class Repositories {
	readonly #run: Runner;
	readonly #turns = new Turns(AT_ONCE);

	constructor(run: Runner = runProgram) {
		this.#run = run;
	}

	/** The GitHub repository that holds `folder`, if one does. */
	async at(folder: string): Promise<Found | undefined> {
		if (!isAbsolute(folder)) return undefined;
		const from = await standing(folder);
		if (from === undefined) return undefined;
		try {
			const common = (
				await this.#run("git", ["-C", from, "rev-parse", "--path-format=absolute", "--git-common-dir"])
			).trim();
			const repository = githubName(await this.#run("git", ["-C", from, "remote", "get-url", "origin"]));
			if (repository === undefined) return undefined;
			return { repository, folder: basename(common) === ".git" ? dirname(common) : common };
		} catch (error) {
			// Not in a repository, or one without an origin: git says so by exiting with a number.
			if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string")
				throw error;
			return undefined;
		}
	}

	/** The repositories sessions worked in since `since`, last used first, each once. */
	async used(since: number): Promise<Used[]> {
		const nibble = process.env.NIBBLE_BIN ?? "nibble";
		const json = await this.#run(nibble, ["session", "search", "--json", "--limit", String(SESSIONS)]);
		const found = await Promise.all(
			[...foldersOf(json, since)].map(async ([folder, at]) => ({
				at,
				found: await this.#turns.run(() => this.at(folder)),
			})),
		);
		const names = new Map<string, Used>();
		for (const { at, found: one } of found.sort((a, b) => b.at - a.at)) {
			const name = one?.repository.toLowerCase();
			if (one !== undefined && name !== undefined && !names.has(name)) names.set(name, { ...one, at });
		}
		return [...names.values()];
	}

	/** Where `branch` is checked out among the worktrees of the repository at `folder`. */
	async checkout(folder: string, branch: string): Promise<string | undefined> {
		return worktreeOn(await this.#run("git", ["-C", folder, "worktree", "list", "--porcelain"]), branch);
	}
}
