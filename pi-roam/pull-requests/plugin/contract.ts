// The pull requests plugin's contract: what the page shows and the one owner-only object it asks. Data only.
import {
	arr,
	bool,
	EpochMs,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { pullsPlugin } from "./plugin.ts";

/** The app, at Global. */
export const PullsApp = pullsPlugin.app("pulls");

/** The most characters a comment says, and lines it is on. */
export const COMMENT_MAX = 8_000;
export const QUOTE_LINES_MAX = 50;
/** The most characters of each of those lines a comment keeps, enough to find them again. */
export const QUOTE_TEXT_MAX = 4_000;
/** The most comments one pull request keeps. */
export const COMMENTS_MAX = 200;
/** A pull request nobody touched for this long is folded in the list and not counted on Home. */
export const QUIET_AFTER = 30 * 24 * 60 * 60 * 1000;

/** A GitHub repository: `owner/name`. */
export const RepositoryName = str({ min: 3, max: 200, pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$" });

/** A repository sessions worked in lately, or one the owner added (`pinned`), and its main checkout. */
export const Repository = obj({ repository: RepositoryName, folder: str(), pinned: bool() });
export type Repository = Static<typeof Repository>;

export const Checks = union([oneOf("passing", "failing", "pending"), nul()]);
export const ReviewDecision = union([oneOf("approved", "changes_requested", "required"), nul()]);

/** A check of the newest commit that failed or, if not `failed`, still runs. */
export const Check = obj({ name: str(), failed: bool(), url: union([str(), nul()]) });
export type Check = Static<typeof Check>;

/** A pull request as the list shows it. */
export const Pull = obj({
	number: int({ min: 1 }),
	title: str(),
	author: str(),
	draft: bool(),
	head: str(),
	headSha: str(),
	base: str(),
	url: str(),
	fork: bool(),
	updated: EpochMs,
	added: int({ min: 0 }),
	removed: int({ min: 0 }),
	checks: Checks,
	/** The checks that haven't passed; null when GitHub has more than vert reads. */
	openChecks: union([arr(Check), nul()]),
	/** Whether it conflicts with its base; null until GitHub knows. */
	conflicts: union([bool(), nul()]),
	/** Whether an app opened it, such as Dependabot. */
	bot: bool(),
	review: ReviewDecision,
});
export type Pull = Static<typeof Pull>;

/** A repository's open pull requests, last touched first; `total` counts those beyond the most vert lists too. */
const OPEN = { total: int({ min: 0 }), pulls: arr(Pull) };
export const OpenPulls = obj(OPEN);
export type OpenPulls = Static<typeof OpenPulls>;

/** How far the owner is with a pull request. */
export const Mark = obj({
	number: int({ min: 1 }),
	/** Comments not sent yet. */
	drafts: int({ min: 0 }),
	/** The newest commit when comments were last sent; null before. */
	sentTo: union([str(), nul()]),
	/** An explanation of the newest commit: being made, or how many of its points are open; null without one. */
	explaining: bool(),
	/** Whether the last try since the server started failed; the pull request says why. */
	explainFailed: bool(),
	openPoints: union([int({ min: 0 }), nul()]),
});
export type Mark = Static<typeof Mark>;

const CheckName = str({ min: 1, max: 500 });
/** A repository's pull requests with the owner's marks on them, and the checks the owner doesn't count there. */
export const Board = obj({ ...OPEN, marks: arr(Mark), ignored: arr(CheckName) });
export type Board = Static<typeof Board>;

/** A changed file. `digest` stands for its diff, whatever lines it moved to: a "viewed" mark is on a digest. */
export const PullFile = obj({
	path: str(),
	oldPath: union([str(), nul()]),
	status: oneOf("added", "modified", "deleted", "renamed"),
	added: int({ min: 0 }),
	removed: int({ min: 0 }),
	binary: bool(),
	digest: str(),
});
export type PullFile = Static<typeof PullFile>;

/** One pull request, without its files' lines. */
export const PullDetail = obj({
	pull: Pull,
	body: str(),
	state: oneOf("open", "closed", "merged"),
	files: arr(PullFile),
});
export type PullDetail = Static<typeof PullDetail>;

/** A line of a diff, with its number on each side it is on. */
export const DiffLine = obj({
	kind: oneOf("context", "added", "removed"),
	old: union([int({ min: 0 }), nul()]),
	new: union([int({ min: 0 }), nul()]),
	text: str(),
});
export const Hunk = obj({ header: str(), lines: arr(DiffLine) });
export type Hunk = Static<typeof Hunk>;

/** Code a claim of an explanation is about: a file, or one hunk of it (from 0). */
export const CodeRef = obj({ path: str(), hunk: union([int({ min: 0 }), nul()]), label: str() });
export type CodeRef = Static<typeof CodeRef>;

const Change = oneOf("added", "changed", "removed", "same");
/** A picture of the change: boxes, and arrows from one box to another by their place in `nodes`. */
export const Diagram = obj({
	title: str(),
	nodes: arr(obj({ label: str(), change: Change, refs: arr(CodeRef) })),
	edges: arr(obj({ from: int({ min: 0 }), to: int({ min: 0 }), label: str(), change: Change })),
});
export type Diagram = Static<typeof Diagram>;

/** What a coding agent said of a pull request at `headSha`, through vert. */
export const Explanation = obj({
	agent: union([str(), nul()]),
	headSha: str(),
	intent: str(),
	/** Missing when the agent drew none, and from explanations kept by earlier versions. */
	diagram: opt(Diagram),
	steps: arr(obj({ title: str(), detail: str(), refs: arr(CodeRef) })),
	behaviors: arr(obj({ title: str(), before: str(), after: str(), refs: arr(CodeRef), tests: arr(str()) })),
	concerns: arr(obj({ text: str(), refs: arr(CodeRef) })),
	/** The repository's own rules the change strains or breaks. */
	rules: arr(obj({ rule: str(), status: oneOf("tension", "violated"), detail: str(), refs: arr(CodeRef) })),
	impact: union([str(), nul()]),
	unexplained: arr(CodeRef),
});
export type Explanation = Static<typeof Explanation>;

/** How an explanation stands; an earlier one stays readable while another is made. */
export const ExplanationNow = obj({
	running: bool(),
	error: union([str(), nul()]),
	explanation: union([Explanation, nul()]),
});
export type ExplanationNow = Static<typeof ExplanationNow>;

export const Side = oneOf("old", "new");
export type Side = Static<typeof Side>;

/**
 * How the owner settled a point of `needs.ts`: as fine, or by asking for a fix. `headSha`: the commit the point was about,
 * since a fix asked for holds only there: a point that a later commit still has is open again.
 */
/** Longest id of a point. */
export const POINT_ID_MAX = 500;
const PointId = str({ min: 1, max: POINT_ID_MAX });
export const Settled = oneOf("fine", "asked");
const POINT = { id: PointId, headSha: str({ min: 1, max: 64 }) };
/** A point as calls name it. */
export const PointOf = obj(POINT);
export type PointOf = Static<typeof PointOf>;
export const PointState = obj({ ...POINT, state: Settled });
export type PointState = Static<typeof PointState>;

/**
 * Where a comment is: lines `line` to `endLine` of a file's `side`, and their text, which finds them after a push.
 * One on the whole pull request has an empty path and no text.
 */
const ANCHOR = {
	path: str({ max: 4096 }),
	side: Side,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	quote: arr(str({ max: QUOTE_TEXT_MAX }), { max: QUOTE_LINES_MAX }),
	headSha: str({ min: 1, max: 64 }),
};
export const CommentBody = str({ min: 1, max: COMMENT_MAX });

/** A review comment: the owner's draft until `sentAt`; `point`: the one it asks to fix. */
export const Comment = obj({
	...ANCHOR,
	id: str(),
	body: CommentBody,
	at: EpochMs,
	sentAt: union([EpochMs, nul()]),
	point: opt(PointOf),
});
export type Comment = Static<typeof Comment>;

/** A file the owner has seen, at the diff `digest` stands for. */
export const Viewed = obj({ path: str(), digest: str() });

/** What the owner did with a pull request here; `session`: the chat its comments go to, while there is one. */
export const ReviewNow = obj({
	comments: arr(Comment),
	viewed: arr(Viewed),
	session: union([WorkspaceId, nul()]),
	settled: arr(PointState),
	/** The newest commit when comments were last sent; null before. */
	sentTo: union([str(), nul()]),
	/** Checks of the repository the owner doesn't count. */
	ignored: arr(CheckName),
});
export type ReviewNow = Static<typeof ReviewNow>;

const ONE = { repository: RepositoryName, number: int({ min: 1 }) };
/** A pull request by its repository and number. */
export const PullKey = obj(ONE);
export type PullKey = Static<typeof PullKey>;

/** How far back sessions count as "working in" a repository. */
export const DAYS = [7, 30, 90] as const;
export const Days = union([lit(7), lit(30), lit(90)]);
export type Days = Static<typeof Days>;

/**
 * Everything the page asks, for the Pi's owner alone. A repository is always one this answered before or a folder the
 * owner added; the page never names a path to read otherwise.
 */
export const Pulls = pullsPlugin.remote("pulls", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		repositories: method(obj({ days: Days, fresh: bool() }), arr(Repository)),
		/** Adds the repository that holds `folder`, for when no session started inside it. */
		pin: method(obj({ folder: str({ min: 1, max: 4096 }) }), Repository),
		unpin: method(obj({ repository: RepositoryName }), nul()),
		list: method(obj({ repository: RepositoryName, fresh: bool() }), Board),
		/** How many pull requests wait for the owner, over every repository of the last 30 days. */
		count: method(obj({}), int({ min: 0 })),
		detail: method(obj({ ...ONE, fresh: bool() }), PullDetail),
		/** One file's hunks at `headSha`; refused once the pull request moved on. */
		file: method(obj({ ...ONE, headSha: str(), path: str() }), arr(Hunk)),
		explanation: method(PullKey, ExplanationNow),
		/** Starts an explanation unless one runs; `fresh` asks the agent again about the same diff. */
		explain: method(obj({ ...ONE, fresh: bool() }), ExplanationNow),
		review: method(PullKey, ReviewNow),
		setViewed: method(obj({ ...ONE, path: str(), digest: str(), viewed: bool() }), ReviewNow),
		/** Keeps a draft; `point`: the one it asks to fix, which is settled until the draft is removed. */
		comment: method(obj({ ...ONE, ...ANCHOR, body: CommentBody, point: opt(PointOf) }), ReviewNow),
		/** Puts a point away as fine, or opens it again. */
		settle: method(obj({ ...ONE, point: PointOf, settled: bool() }), ReviewNow),
		/** Stops counting a check in this repository, or counts it again. */
		ignore: method(obj({ ...ONE, check: CheckName, ignored: bool() }), ReviewNow),
		/** Changes a draft. */
		edit: method(obj({ ...ONE, id: str(), body: CommentBody }), ReviewNow),
		remove: method(obj({ ...ONE, id: str() }), ReviewNow),
		/** Sends the drafts as one message to the pull request's review chat, made at the first send. */
		send: method(PullKey, ReviewNow),
		/** Merges on GitHub as the owner, unless the pull request moved on from `headSha`; answers how it stands then. */
		merge: method(obj({ ...ONE, headSha: str({ min: 1, max: 64 }) }), PullDetail),
	},
});
