// Merging a pull request with gh, GitHub's own program, signed in as the owner.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const TIMEOUT = 60_000;
/** The flag for each of GitHub's merge methods. */
const METHODS: Readonly<Record<string, string>> = { MERGE: "--merge", SQUASH: "--squash", REBASE: "--rebase" };

/** Runs gh with `args` and answers what it printed. */
export type GhRunner = (args: readonly string[]) => Promise<string>;

const runGh: GhRunner = async (args) => {
	try {
		const { stdout } = await execFileAsync(process.env.GH_BIN ?? "gh", [...args], {
			encoding: "utf8",
			timeout: TIMEOUT,
			windowsHide: true,
			env: { ...process.env, GH_PROMPT_DISABLED: "1" },
		});
		return stdout;
	} catch (error) {
		throw ghFailure(error);
	}
};

/** Why gh failed, in words for the owner, from what execFile threw. */
export function ghFailure(error: unknown): Error {
	const failed = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
	if (failed.code === "ENOENT") return new Error("gh isn't installed; GitHub's program merges pull requests");
	if (failed.killed === true)
		return new Error("gh took too long. The pull request may have merged: refresh before you try again");
	const said = typeof failed.stderr === "string" ? failed.stderr.trim() : "";
	return new Error(said === "" ? "gh stopped without saying why" : said, { cause: error });
}

/** Merges `repository`'s pull request `number` with the repository's own method, unless it moved on from `headSha`. */
export async function merge(
	{ repository, number, headSha }: { readonly repository: string; readonly number: number; readonly headSha: string },
	run: GhRunner = runGh,
): Promise<void> {
	const wanted = (
		await run(["repo", "view", repository, "--json", "viewerDefaultMergeMethod", "--jq", ".viewerDefaultMergeMethod"])
	).trim();
	const method = METHODS[wanted];
	if (method === undefined) throw new Error(`GitHub answered with a merge method this doesn't know: ${wanted}`);
	await run(["pr", "merge", String(number), "--repo", repository, method, "--match-head-commit", headSha]);
}
