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
	review: ReviewDecision,
});
export type Pull = Static<typeof Pull>;

/** A repository's open pull requests, last touched first; `total` counts those beyond the most vert lists too. */
export const OpenPulls = obj({ total: int({ min: 0 }), pulls: arr(Pull) });
export type OpenPulls = Static<typeof OpenPulls>;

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

/** What a coding agent said of a pull request at `headSha`, through vert. */
export const Explanation = obj({
	agent: union([str(), nul()]),
	headSha: str(),
	intent: str(),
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

/** Where a comment is: lines `line` to `endLine` of a file's `side`, and their text, which finds them after a push. */
const ANCHOR = {
	path: str({ min: 1, max: 4096 }),
	side: Side,
	line: int({ min: 1 }),
	endLine: int({ min: 1 }),
	quote: arr(str({ max: QUOTE_TEXT_MAX }), { min: 1, max: QUOTE_LINES_MAX }),
	headSha: str({ min: 1, max: 64 }),
};
export const CommentBody = str({ min: 1, max: COMMENT_MAX });

/** A review comment: the owner's draft until `sentAt`. */
export const Comment = obj({ ...ANCHOR, id: str(), body: CommentBody, at: EpochMs, sentAt: union([EpochMs, nul()]) });
export type Comment = Static<typeof Comment>;

/** A file the owner has seen, at the diff `digest` stands for. */
export const Viewed = obj({ path: str(), digest: str() });

/** What the owner did with a pull request here; `session`: the chat its comments go to, while there is one. */
export const ReviewNow = obj({
	comments: arr(Comment),
	viewed: arr(Viewed),
	session: union([WorkspaceId, nul()]),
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
		list: method(obj({ repository: RepositoryName, fresh: bool() }), OpenPulls),
		/** How many open pull requests were touched lately, over every repository of the last 30 days. */
		count: method(obj({}), int({ min: 0 })),
		detail: method(obj({ ...ONE, fresh: bool() }), PullDetail),
		/** One file's hunks at `headSha`; refused once the pull request moved on. */
		file: method(obj({ ...ONE, headSha: str(), path: str() }), arr(Hunk)),
		explanation: method(PullKey, ExplanationNow),
		/** Starts an explanation unless one runs; `fresh` asks the agent again about the same diff. */
		explain: method(obj({ ...ONE, fresh: bool() }), ExplanationNow),
		review: method(PullKey, ReviewNow),
		setViewed: method(obj({ ...ONE, path: str(), digest: str(), viewed: bool() }), ReviewNow),
		comment: method(obj({ ...ONE, ...ANCHOR, body: CommentBody }), ReviewNow),
		/** Changes a draft. */
		edit: method(obj({ ...ONE, id: str(), body: CommentBody }), ReviewNow),
		remove: method(obj({ ...ONE, id: str() }), ReviewNow),
		/** Sends the drafts as one message to the pull request's review chat, made at the first send. */
		send: method(PullKey, ReviewNow),
	},
});
