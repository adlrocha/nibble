// What a pull request needs from its owner: where it stands in the list, and the points to settle before it merges.
// Plain rules over what GitHub, vert, the agent's explanation and the owner's own marks say.
import type { Check, CodeRef, Explanation, Mark, PointState, Pull } from "./contract.ts";

/** What holds a pull request back on GitHub, without the checks the owner told the app not to count. */
export type Holding = {
	readonly failed: readonly Check[];
	readonly running: readonly Check[];
	/** Checks fail or run that GitHub didn't name. */
	readonly unnamed: "failing" | "pending" | null;
};

export function holdingOf({ checks, openChecks }: Pull, ignored: readonly string[]): Holding {
	if (openChecks === null)
		return { failed: [], running: [], unnamed: checks === "failing" || checks === "pending" ? checks : null };
	const counted = openChecks.filter(({ name }) => !ignored.includes(name));
	return {
		failed: counted.filter(({ failed }) => failed),
		running: counted.filter(({ failed }) => !failed),
		unnamed: null,
	};
}

/**
 * Where a pull request stands, by who acts next. `again`: new commits since the owner's comments; `ready`: nothing
 * holds it; `agent`: the comments are with the agent; `blocked`: a draft, a conflict or its checks hold it; `bots`:
 * an app opened it.
 */
export const STAGES = ["again", "ready", "agent", "blocked", "bots"] as const;
export type Stage = (typeof STAGES)[number];

export function stageOf(pull: Pull, mark: Mark | undefined, ignored: readonly string[]): Stage {
	const { failed, running, unnamed } = holdingOf(pull, ignored);
	const sentTo = mark?.sentTo ?? null;
	if (sentTo !== null)
		// Its checks end first: until then the agent may still push.
		return sentTo === pull.headSha || running.length > 0 || unnamed === "pending" ? "agent" : "again";
	if (pull.bot) return "bots";
	const isHeld =
		pull.draft ||
		pull.conflicts === true ||
		pull.review === "changes_requested" ||
		failed.length + running.length > 0 ||
		unnamed !== null;
	return isHeld ? "blocked" : "ready";
}

/** Who says that a point needs a look. */
export type Source = "github" | "vert" | "agent";

/** Something to settle: with a fix, or by the owner saying it is fine. `id` changes with what it says. */
export type Point = {
	readonly id: string;
	readonly kind: "conflict" | "check" | "violated" | "tension" | "concern" | "unexplained" | "untested";
	readonly source: Source;
	/** The rule, the behavior or the check it is about. */
	readonly title: string;
	readonly text: string;
	readonly refs: readonly CodeRef[];
	readonly url: string | null;
	/** The commit it is about. */
	readonly headSha: string;
};

const ID_MAX = 500;
const pointOf = (
	headSha: string,
	kind: Point["kind"],
	source: Source,
	title: string,
	text = "",
	refs: readonly CodeRef[] = [],
	about = `${title}\n${text}`,
): Point => ({ id: `${kind}\n${about}`.slice(0, ID_MAX), kind, source, title, text, refs, url: null, headSha });

/** What GitHub says stands in the way. Each commit has points of its own: a fix that didn't work shows again. */
export function githubPoints(pull: Pull, ignored: readonly string[]): Point[] {
	const { headSha } = pull;
	const checks = holdingOf(pull, ignored).failed.map(({ name, url }) => ({
		...pointOf(headSha, "check", "github", name, "", [], `${headSha}\n${name}`),
		url,
	}));
	return [
		...(pull.conflicts === true ? [pointOf(headSha, "conflict", "github", pull.base, "", [], headSha)] : []),
		...checks,
	];
}

/** What the explanation leaves to check, the gravest first. */
export function explainedPoints({ headSha, rules, concerns, unexplained, behaviors }: Explanation): Point[] {
	const broken = (status: "violated" | "tension") =>
		rules
			.filter((rule) => rule.status === status)
			.map(({ rule, detail, refs }) => pointOf(headSha, status, "agent", rule, detail, refs));
	const left = unexplained.map(({ path, label }) => `${path} ${label}`).join("\n");
	return [
		...broken("violated"),
		...concerns.map(({ text, refs }) => pointOf(headSha, "concern", "agent", "", text, refs)),
		...broken("tension"),
		...(unexplained.length > 0 ? [pointOf(headSha, "unexplained", "vert", "", "", unexplained, left)] : []),
		...behaviors
			.filter(({ tests }) => tests.length === 0)
			.map(({ title, after, refs }) => pointOf(headSha, "untested", "agent", title, after, refs)),
	];
}

/** The points nobody settled: fine ones stay so, and a fix asked for is checked again once a commit came. */
export function openPoints(points: readonly Point[], settled: readonly PointState[]): Point[] {
	return points.filter(
		({ id, headSha }) => !settled.some((one) => one.id === id && (one.state === "fine" || one.headSha === headSha)),
	);
}
