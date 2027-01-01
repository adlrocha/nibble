// A vert and a nibble that answer from files in a folder of the test's own, and a real git repository between them.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Line = readonly ["context" | "added" | "removed", number | null, number | null, string];

/** A pull request as vert prints it. */
export const pull = (number: number, more: object = {}) => ({
	number,
	title: `Change ${number}`,
	author: "ann",
	draft: false,
	head: `feat/${number}`,
	head_sha: "a".repeat(40),
	base: "main",
	url: `https://github.com/acme/app/pull/${number}`,
	fork: false,
	updated: Math.floor(Date.now() / 1000),
	added: 2,
	removed: 1,
	checks: "passing",
	review: null,
	...more,
});

export const LINES: readonly Line[] = [
	["context", 1, 1, "const one = 1;"],
	["removed", 2, null, "const two = 3;"],
	["added", null, 2, "const two = 2;"],
	["added", null, 3, "const three = 3;"],
];

/** A changed file as vert prints it. */
export const file = (path: string, lines: readonly Line[] = LINES) => ({
	path,
	old_path: null,
	status: "modified",
	added: lines.filter(([kind]) => kind === "added").length,
	removed: lines.filter(([kind]) => kind === "removed").length,
	binary: false,
	hunks: [
		{
			header: "@@ -1,2 +1,3 @@",
			lines: lines.map(([kind, old_no, new_no, content]) => ({ kind, old_no, new_no, content })),
		},
	],
});

/** What `vert pr N --json` prints. */
export const whole = (number: number, files: readonly object[], more: object = {}) => ({
	version: 1,
	repository: "acme/app",
	pull: { ...pull(number, more), body: "Why it changes.", state: "open" },
	files,
});

/** An agent's explanation as vert prints it. */
export const EXPLANATION = {
	agent: "pi",
	cached: false,
	intent: "Corrects two.",
	steps: [
		{
			title: "Read the constant",
			detail: "It was wrong.",
			refs: [{ path: "src/a.ts", hunk: 0, label: "src/a.ts:2" }],
		},
	],
	diagram: null,
	concerns: [{ text: "Who reads it?", refs: [] }],
	unexplained: [],
	dropped: 0,
	behaviors: [{ title: "Two", kind: "changed", before: "3", after: "2", refs: [], verified_by_tests: [] }],
	invariant_checks: [
		{ id: "a", rule: "Keep it small", status: "upheld", detail: "", refs: [] },
		{ id: "b", rule: "Test it", status: "tension", detail: "No test.", refs: [] },
	],
	arch_impact: null,
	untested_behaviors: 1,
};

/** The stubs' folder, with a clone of `acme/app` a session worked in. */
export class Stubs {
	readonly home = mkdtempSync(join(tmpdir(), "nibble-pulls-"));
	readonly repository = join(this.home, "app");
	readonly #before = { VERT_BIN: process.env.VERT_BIN, NIBBLE_BIN: process.env.NIBBLE_BIN };

	constructor() {
		mkdirSync(this.repository);
		this.git("init", "-q", "-b", "main");
		this.git("remote", "add", "origin", "git@github.com:acme/app.git");
		this.git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "start");
		this.answer("sessions", [{ host_workspace: this.repository, updated_at: new Date().toISOString() }]);
		this.answer("prs", { version: 1, repository: "acme/app", total: 1, pulls: [pull(7)] });
		this.answer("pr", whole(7, [file("src/a.ts")]));
		process.env.NIBBLE_BIN = this.#program("nibble", `cat "${this.home}/sessions.json"`);
		process.env.VERT_BIN = this.#program(
			"vert",
			`if [ -e "${this.home}/fail" ]; then cat "${this.home}/fail" >&2; exit 2; fi
while [ -e "${this.home}/hold" ]; do sleep 0.05; done
case "$*" in *--explain*) cat "${this.home}/explain.json";; prs*) cat "${this.home}/prs.json";; *) cat "${this.home}/pr.json";; esac`,
		);
	}

	git(...args: string[]): string {
		return execFileSync("git", ["-C", this.repository, ...args], { encoding: "utf8" });
	}

	/** What the stubs print next for `what`. */
	answer(what: "sessions" | "prs" | "pr" | "explain", value: unknown): void {
		writeFileSync(join(this.home, `${what}.json`), JSON.stringify(value));
	}

	/** Makes vert fail, saying `words`. */
	fail(words: string): void {
		writeFileSync(join(this.home, "fail"), words);
	}

	/** Makes vert wait before it answers, until let go. */
	hold(isHeld: boolean): void {
		if (isHeld) writeFileSync(join(this.home, "hold"), "");
		else rmSync(join(this.home, "hold"), { force: true });
	}

	#program(name: string, script: string): string {
		const path = join(this.home, name);
		writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
		return path;
	}

	close(): void {
		for (const [name, value] of Object.entries(this.#before))
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		rmSync(this.home, { recursive: true, force: true });
	}
}
