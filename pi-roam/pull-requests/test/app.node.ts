// The scripted vert and nibble of a page test, in the test's process: set up before the case's server starts.
import { EXPLANATION, file, pull, Stubs, whole } from "./stubs.ts";

let stubs: Stubs | undefined;
process.on("exit", () => stubs?.close());

/** Two pull requests, one untouched for long; the first changes two files. */
export async function script(): Promise<void> {
	stubs?.close();
	stubs = new Stubs();
	stubs.answer("prs", { version: 1, total: 120, pulls: [pull(7), pull(3, { updated: 1, title: "Forgotten" })] });
	stubs.answer("pr", whole(7, [file("src/a.ts"), file("src/b.ts")]));
	stubs.answer("explain", { ...whole(7, []), explanation: EXPLANATION });
}

/** A push that changes `src/a.ts` above its commented line, and leaves `src/b.ts`. */
export async function push(): Promise<void> {
	const changed = file("src/a.ts", [
		["added", null, 1, "// Numbers."],
		["context", 1, 2, "const one = 1;"],
		["added", null, 3, "const two = 2;"],
	]);
	stubs?.answer("pr", whole(7, [changed, file("src/b.ts")], { head_sha: "b".repeat(40) }));
}

export async function failWith(words: string): Promise<void> {
	stubs?.fail(words);
}

/** Makes vert slow to answer, until let go. */
export async function hold(isHeld: boolean): Promise<void> {
	stubs?.hold(isHeld);
}
