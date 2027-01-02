// What a pull request needs from its owner: where it stands in the list, and the points to settle before it merges.
// Plain rules over what GitHub, vert, the agent's explanation and the owner's own marks say.
import {
	type Check,
	type CodeRef,
	type Explanation,
	type Mark,
	POINT_ID_MAX,
	type PointState,
	type Pull,
	QUIET_AFTER,
} from "./contract.ts";

/** Whether nobody touched it for long: it folds in the list and isn't counted, unless the owner sent comments on it. */
export function isQuiet(pull: Pull, mark: Mark | undefined): boolean {
	return pull.updated < Date.now() - QUIET_AFTER && (mark?.sentTo ?? null) === null;
}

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
		// Right after a push GitHub doesn't know yet: it may conflict.
		pull.conflicts !== false ||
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

/** `text` within an id's length; one cut short ends in a hash of all of it, so that it is still told from others. */
function bounded(text: string): string {
	if (text.length <= POINT_ID_MAX) return text;
	let hash = 0n;
	for (const character of text)
		hash = BigInt.asUintN(64, (hash ^ BigInt(character.codePointAt(0)!)) * 0x100000001b3n + 1n);
	const end = `#${hash.toString(16)}`;
	return text.slice(0, POINT_ID_MAX - end.length) + end;
}

type Said = Pick<Point, "headSha" | "kind" | "source"> &
	Partial<Pick<Point, "title" | "text" | "refs" | "url">> & {
		/** What tells it from others of its kind; its words unless given. */
		readonly about?: string;
	};
function pointOf({ title = "", text = "", refs = [], url = null, about = `${title}\n${text}`, ...said }: Said): Point {
	return { ...said, id: bounded(`${said.kind}\n${about}`), title, text, refs, url };
}

/** What GitHub says stands in the way. Each commit has points of its own: a fix that didn't work shows again. */
export function githubPoints(pull: Pull, ignored: readonly string[]): Point[] {
	const { headSha, base } = pull;
	const from = { headSha, source: "github" } as const;
	return [
		...(pull.conflicts === true ? [pointOf({ ...from, kind: "conflict", title: base, about: headSha })] : []),
		...holdingOf(pull, ignored).failed.map(({ name, url }) =>
			pointOf({ ...from, kind: "check", title: name, url, about: `${headSha}\n${name}` }),
		),
	];
}

/** What the explanation leaves to check, the gravest first. */
export function explainedPoints({ headSha, rules, concerns, unexplained, behaviors }: Explanation): Point[] {
	const from = { headSha, source: "agent" } as const;
	const broken = (status: "violated" | "tension") =>
		rules
			.filter((rule) => rule.status === status)
			.map(({ rule, detail, refs }) => pointOf({ ...from, kind: status, title: rule, text: detail, refs }));
	const left = unexplained.map(({ path, label }) => `${path} ${label}`).join("\n");
	return [
		...broken("violated"),
		...concerns.map(({ text, refs }) => pointOf({ ...from, kind: "concern", text, refs })),
		...broken("tension"),
		...(unexplained.length > 0
			? [pointOf({ headSha, source: "vert", kind: "unexplained", refs: unexplained, about: left })]
			: []),
		...behaviors
			.filter(({ tests }) => tests.length === 0)
			.map(({ title, after, refs }) => pointOf({ ...from, kind: "untested", title, text: after, refs })),
	];
}

/** The points nobody settled: fine ones stay so, and a fix asked for is checked again once a commit came. */
export function openPoints(points: readonly Point[], settled: readonly PointState[]): Point[] {
	return points.filter(
		({ id, headSha }) => !settled.some((one) => one.id === id && (one.state === "fine" || one.headSha === headSha)),
	);
}
