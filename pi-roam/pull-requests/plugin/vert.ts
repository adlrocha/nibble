// The process boundary to vert, which reads GitHub and asks the coding agent: its JSON, checked before it is trusted.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { Check, CodeRef, Diagram, Explanation, Hunk, OpenPulls, Pull, PullDetail, PullFile } from "./contract.ts";

const execFileAsync = promisify(execFile);
/** GitHub stops at 20,000 changed lines; their JSON is far below this. */
const MAX_OUTPUT = 128 * 1024 * 1024;
const READ_TIMEOUT = 90_000;
/** vert gives the agent 600 seconds; this only ends a vert that hangs. */
const EXPLAIN_TIMEOUT = 11 * 60_000;
/** The most pull requests vert lists. */
const PULLS_MAX = 100;
/** The version of vert's JSON this reads. */
const VERSION = 1;

/** Runs vert with `args` and answers what it printed. */
export type VertRunner = (args: readonly string[], timeout: number) => Promise<string>;

/** A pull request with every file's lines, as the server keeps it. */
export type WholePull = PullDetail & { readonly hunks: ReadonlyMap<string, Hunk[]> };

/** A failure of vert, in words for the owner. */
export class VertError extends Error {}

const UPDATE = "run nibble's installer again to update it";

/** Why vert failed, from what execFile threw. */
export function vertFailure(error: unknown): VertError {
	const failed = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
	if (failed.code === "ENOENT") return new VertError("vert isn't installed; run nibble's installer");
	const said = typeof failed.stderr === "string" ? failed.stderr.trim() : "";
	// Before these commands existed, vert took them for a folder and refused the flag.
	if (said.includes("unexpected argument '--json'") || said.includes("unrecognized subcommand"))
		return new VertError(`this vert can't print pull requests; ${UPDATE}`);
	if (failed.killed === true) return new VertError("vert took too long; try again");
	const why = said.replace(/^vert: /, "");
	return new VertError(why === "" ? "vert stopped without saying why" : why, { cause: error });
}

const runVert: VertRunner = async (args, timeout) => {
	try {
		const { stdout } = await execFileAsync(process.env.VERT_BIN ?? "vert", [...args], {
			encoding: "utf8",
			timeout,
			maxBuffer: MAX_OUTPUT,
			windowsHide: true,
		});
		return stdout;
	} catch (error) {
		throw vertFailure(error);
	}
};

type Json = Record<string, unknown>;

function wrong(what: string): VertError {
	return new VertError(`vert answered with an unexpected ${what}; ${UPDATE}`);
}
function object(value: unknown, what: string): Json {
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw wrong(what);
	return value as Json;
}
function list<T>(value: unknown, what: string, each: (one: Json) => T): T[] {
	if (!Array.isArray(value)) throw wrong(what);
	return value.map((one) => each(object(one, what)));
}
function text(from: Json, field: string): string {
	const value = from[field];
	if (typeof value !== "string") throw wrong(field);
	return value;
}
function whole(from: Json, field: string): number {
	const value = from[field];
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw wrong(field);
	return value;
}
function flag(from: Json, field: string): boolean {
	const value = from[field];
	if (typeof value !== "boolean") throw wrong(field);
	return value;
}
function orNull<T>(from: Json, field: string, read: (from: Json, field: string) => T): T | null {
	return from[field] === null || from[field] === undefined ? null : read(from, field);
}
function among<const T extends string>(...choices: readonly T[]) {
	return (from: Json, field: string): T => {
		const found = choices.find((choice) => choice === from[field]);
		if (found === undefined) throw wrong(field);
		return found;
	};
}

const checksOf = among("passing", "failing", "pending");
const reviewOf = among("approved", "changes_requested", "required");
const stateOf = among("open", "closed", "merged");
const statusOf = among("added", "modified", "deleted", "renamed");
const kindOf = among("context", "added", "removed");

function output(json: string): Json {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		throw wrong("answer");
	}
	const answer = object(parsed, "answer");
	if (answer.version !== VERSION) throw wrong("version");
	return answer;
}

/** A page to link to: whoever reports a check names it, so only the web's own addresses count. */
function pageOf(from: Json, field: string): string | null {
	const url = orNull(from, field, text);
	return url !== null && /^https?:\/\//i.test(url) ? url : null;
}

const checkOf = (from: Json): Check => ({
	name: text(from, "name"),
	failed: flag(from, "failed"),
	url: pageOf(from, "url"),
});

function pullOf(from: Json): Pull {
	// Left out by a vert from before it was read: not the same as null, which is an answer.
	if (from.open_checks === undefined) throw wrong("open_checks");
	return {
		number: whole(from, "number"),
		title: text(from, "title"),
		author: text(from, "author"),
		draft: flag(from, "draft"),
		head: text(from, "head"),
		headSha: text(from, "head_sha"),
		base: text(from, "base"),
		url: text(from, "url"),
		fork: flag(from, "fork"),
		updated: (whole(from, "updated") * 1000) as EpochMs,
		added: whole(from, "added"),
		removed: whole(from, "removed"),
		checks: orNull(from, "checks", checksOf),
		openChecks: from.open_checks === null ? null : list(from.open_checks, "open_checks", checkOf),
		conflicts: orNull(from, "conflicts", flag),
		bot: flag(from, "bot"),
		review: orNull(from, "review", reviewOf),
	};
}

function hunkOf(from: Json): Hunk {
	return {
		header: text(from, "header"),
		lines: list(from.lines, "lines", (line) => ({
			kind: kindOf(line, "kind"),
			old: orNull(line, "old_no", whole),
			new: orNull(line, "new_no", whole),
			text: text(line, "content"),
		})),
	};
}

/**
 * Stands for a file's diff. Line numbers stay out, so a rebase that only moved the lines keeps it. vert doesn't say
 * what is in a binary file, so each commit gives one another digest.
 */
function digestOf(file: Omit<PullFile, "digest">, hunks: readonly Hunk[], headSha: string): string {
	const lines = hunks.map((hunk) => hunk.lines.map((line) => [line.kind, line.text]));
	const parts = [file.path, file.oldPath, file.status, file.added, file.removed, file.binary ? headSha : lines];
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function refOf(from: Json): CodeRef {
	return { path: text(from, "path"), hunk: orNull(from, "hunk", whole), label: text(from, "label") };
}
const refsOf = (from: Json) => list(from.refs, "refs", refOf);

const changeOf = among("added", "changed", "removed", "same");

function diagramOf(from: Json): Diagram | undefined {
	if (from.diagram === null || from.diagram === undefined) return undefined;
	const diagram = object(from.diagram, "diagram");
	const nodes = list(diagram.nodes, "nodes", (node) => ({
		label: text(node, "label"),
		change: changeOf(node, "change"),
		refs: refsOf(node),
	}));
	const edges = list(diagram.edges, "edges", (edge) => ({
		from: whole(edge, "from"),
		to: whole(edge, "to"),
		label: text(edge, "label"),
		change: changeOf(edge, "change"),
	}));
	if (edges.some(({ from: start, to }) => start >= nodes.length || to >= nodes.length)) throw wrong("edges");
	return { title: text(diagram, "title"), nodes, edges };
}

function explanationOf(from: Json, headSha: string): Explanation {
	const tests = (value: unknown) => {
		if (!Array.isArray(value) || !value.every((one) => typeof one === "string")) throw wrong("tests");
		return value;
	};
	const diagram = diagramOf(from);
	return {
		agent: orNull(from, "agent", text),
		headSha,
		intent: text(from, "intent"),
		...(diagram === undefined ? {} : { diagram }),
		steps: list(from.steps, "steps", (step) => ({
			title: text(step, "title"),
			detail: text(step, "detail"),
			refs: refsOf(step),
		})),
		behaviors: list(from.behaviors, "behaviors", (one) => ({
			title: text(one, "title"),
			before: text(one, "before"),
			after: text(one, "after"),
			refs: refsOf(one),
			tests: tests(one.verified_by_tests),
		})),
		concerns: list(from.concerns, "concerns", (one) => ({ text: text(one, "text"), refs: refsOf(one) })),
		rules: list(from.invariant_checks, "rules", (one) => ({
			rule: text(one, "rule") || text(one, "id"),
			status: text(one, "status"),
			detail: text(one, "detail"),
			refs: refsOf(one),
		})).flatMap(({ status, ...rule }) =>
			status === "tension" || status === "violated" ? [{ ...rule, status } as const] : [],
		),
		impact: orNull(from, "arch_impact", text),
		unexplained: list(from.unexplained, "unexplained", refOf),
	};
}

/** Reads `vert prs --json`. */
export function parsePulls(json: string): OpenPulls {
	const answer = output(json);
	return { total: whole(answer, "total"), pulls: list(answer.pulls, "pulls", pullOf) };
}

/** Reads `vert pr N --json`. */
export function parsePull(json: string): WholePull {
	const answer = output(json);
	const pull = object(answer.pull, "pull");
	const headSha = text(pull, "head_sha");
	const hunks = new Map<string, Hunk[]>();
	const files = list(answer.files, "files", (from): PullFile => {
		const file = {
			path: text(from, "path"),
			oldPath: orNull(from, "old_path", text),
			status: statusOf(from, "status"),
			added: whole(from, "added"),
			removed: whole(from, "removed"),
			binary: flag(from, "binary"),
		};
		const own = list(from.hunks, "hunks", hunkOf);
		hunks.set(file.path, own);
		return { ...file, digest: digestOf(file, own, headSha) };
	});
	return { pull: pullOf(pull), body: text(pull, "body"), state: stateOf(pull, "state"), files, hunks };
}

/** Reads the explanation in `vert pr N --json --explain`. */
export function parseExplanation(json: string): Explanation {
	const answer = output(json);
	return explanationOf(object(answer.explanation, "explanation"), text(object(answer.pull, "pull"), "head_sha"));
}

/** vert, with a runner tests can replace. */
export class Vert {
	readonly #run: VertRunner;

	constructor(runner: VertRunner = runVert) {
		this.#run = runner;
	}

	async pulls(folder: string): Promise<OpenPulls> {
		return parsePulls(await this.#run(["prs", folder, "--json", "--max-prs", String(PULLS_MAX)], READ_TIMEOUT));
	}

	async pull(folder: string, number: number): Promise<WholePull> {
		return parsePull(await this.#run(["pr", String(number), folder, "--json"], READ_TIMEOUT));
	}

	async explain(folder: string, number: number, fresh: boolean): Promise<Explanation> {
		const args = ["pr", String(number), folder, "--json", "--explain", ...(fresh ? ["--fresh"] : [])];
		return parseExplanation(await this.#run(args, EXPLAIN_TIMEOUT));
	}
}
