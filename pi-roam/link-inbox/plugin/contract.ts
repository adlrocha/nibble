// The Link inbox kinds and shared schemas (`adlrocha.link-inbox`): a saved link per thing, with what was fetched,
// its summaries (kept, comparable) and its Q&A thread, and one seeded settings thing choosing the model and prompt.
// Data only: every facet imports it.

import {
	arr,
	EpochMs,
	editor,
	evolve,
	type IdOf,
	int,
	listOf,
	method,
	nul,
	obj,
	opt,
	participant,
	Server,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelChoiceOrNull } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./messages.ts";
import { linkInboxPlugin } from "./plugin.ts";

/** The largest source text kept per link, in UTF-16 code units (~200 KB): beyond it the model can't use it anyway. */
export const SOURCE_MAX = 200_000;
/** The longest question; notes, summaries and answers have their own limits. */
export const QUESTION_MAX = 4_000;
export const NOTE_MAX = 500;
export const SUMMARY_MAX = 20_000;
export const ANSWER_MAX = 20_000;
/** The most turns a thread keeps (a question and its answer per turn). */
export const THREAD_TURNS_MAX = 40;
/** The most summaries kept per link (comparison stays a handful). */
export const SUMMARIES_MAX = 8;
/** The most links one inbox lists. */
export const LINKS_MAX = 500;

/** A link to save: an http(s) URL. */
export const LinkUrl = str({ min: 8, max: 4_000 });

// The three sets below are typed strings, not `oneOf`: tables that owners already have are recorded with a plain string,
// and Pi refuses to open one whose definition changed in place.

/** How a link's fetch stands. */
type FetchStatus = "pending" | "fetching" | "fetched" | "failed";
/** What read a link's text; `manual`: the owner wrote it. */
type Fetcher = "fxtwitter" | "web" | "pdf" | "browser" | "manual";
/** How a turn stands. */
export const TurnStatus = str<"answering" | "answered" | "failed">();

/** How the content fetch went, and from where it was read. */
export const FetchState = obj({
	status: str<FetchStatus>(),
	fetcher: opt(str<Fetcher>()),
	title: opt(str()),
	author: opt(str()),
	/** One line a person can act on (never an HTML error page). */
	error: opt(str()),
	fetchedAt: opt(EpochMs),
	/** What a retry with the browser may get that the plain fetch didn't (an X thread's replies). */
	threadAvailable: opt(str()),
});
export type FetchState = import("@earendil-works/pi-roam/v1").Static<typeof FetchState>;

/** One summary of a link: kept with the model and prompt that made it, so summaries can be compared. */
export const Summary = obj({
	id: str(),
	markdown: str({ max: SUMMARY_MAX }),
	model: opt(str()), // "provider/model", for display
	thinking: opt(str()),
	promptVersion: int({ min: 1 }),
	createdAt: EpochMs,
	preferred: opt(int({ min: 0, max: 1 })), // 1: the one shown first
});
export type Summary = import("@earendil-works/pi-roam/v1").Static<typeof Summary>;

/** One turn of a link's thread: a question and, once it finished, its answer. */
export const Turn = obj({
	id: str(),
	question: str({ min: 1, max: QUESTION_MAX }),
	answer: opt(str({ max: ANSWER_MAX })),
	model: opt(str()),
	status: TurnStatus,
	error: opt(str()),
	askedAt: EpochMs,
});
export type Turn = import("@earendil-works/pi-roam/v1").Static<typeof Turn>;

/** A saved link's one row: what the list and the detail view read. */
export const LinkRow = obj({
	link: str(),
	url: LinkUrl,
	note: opt(str({ max: NOTE_MAX })),
	createdAt: EpochMs,
	archived: int({ min: 0, max: 1 }),
	source: opt(str({ max: SOURCE_MAX })),
	fetch: FetchState,
	summaries: arr(Summary),
	thread: arr(Turn),
});
export type LinkRow = import("@earendil-works/pi-roam/v1").Static<typeof LinkRow>;

/** The link kind's one view. */
export const LinkView = linkInboxPlugin.view("link");
/** The app's id: it draws the inbox at Global. */
export const LinkInboxApp = linkInboxPlugin.app("inbox");
/** The settings kind's view id is none: it has a Settings part only. */

/**
 * A saved link. Read sees everything; Write adds summaries, asks questions, edits the fetched source and archives.
 * Agents get the same ticks through the kind's tools, so a session you give them to can read and dig into links.
 */
export const LinkKind = linkInboxPlugin.thing("link", {
	version: 1,
	make: { atLeast: editor },
	state: { link: LinkRow },
	methods: {
		/** Fetches (or refetches) the link's content; `fullThread` asks for an X thread's whole reply chain. */
		fetch: method(obj({ fullThread: opt(int({ min: 0, max: 1 })) }), nul()),
		/** Summarizes now with the settings' or the given model; the summary is added beside the earlier ones. */
		summarize: method(obj({ model: opt(ModelChoiceOrNull) }), obj({ summary: str() })),
		/** Marks one summary the default shown first. */
		preferSummary: method(obj({ summary: str() }), nul()),
		/** Asks a question on the link's thread; answers `{ turn }` once the answer is in. */
		ask: method(
			obj({ question: str({ min: 1, max: QUESTION_MAX }), model: opt(ModelChoiceOrNull) }),
			obj({ turn: str() }),
		),
		/** Replaces the fetched source text (a manual fix of a bad fetch). */
		setSource: method(obj({ source: str({ max: SOURCE_MAX }) }), nul()),
		/** Archives or unarchives the link. */
		setArchived: method(obj({ archived: int({ min: 0, max: 1 }) }), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["link"], atLeast: viewer },
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "fetch", "summarize", "preferSummary", "ask", "setSource", "setArchived"],
			atLeast: participant,
		},
	},
	input: obj({ url: LinkUrl, note: opt(str({ max: NOTE_MAX })) }),
});

/** A saved link's id. */
export type LinkId = IdOf<typeof LinkKind>;
export const LinkId = str<LinkId>();

/** The inbox's settings: which model and prompt summaries and answers use. One seeded thing in Pi, edited in place. */
export const InboxSettings = obj({
	/** null: the model the nearest Session defaults name (else the first offered model). */
	model: ModelChoiceOrNull,
	/** The summary instructions; the built-in default when empty. */
	prompt: str({ max: 4_000 }),
	/** Rises when the prompt changes: a summary records which prompt version made it. */
	promptVersion: int({ min: 1 }),
});
export type InboxSettings = import("@earendil-works/pi-roam/v1").Static<typeof InboxSettings>;

export const InboxSettingsKind = linkInboxPlugin.thing("settings", {
	version: 1,
	override: true,
	state: { settings: InboxSettings },
	methods: {
		/** Sets the model (null: follow Session defaults). */
		setModel: method(obj({ model: ModelChoiceOrNull }), nul()),
		/** Sets the summary prompt and bumps its version. */
		setPrompt: method(obj({ prompt: str({ max: 4_000 }) }), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["settings"], atLeast: viewer },
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "setModel", "setPrompt"],
			atLeast: editor,
		},
	},
	input: obj({ settings: InboxSettings }),
	seed: {
		name: "Link inbox",
		input: { settings: { model: null, prompt: "", promptVersion: 1 } },
	},
});

/** The settings thing's id. */
export type InboxSettingsId = IdOf<typeof InboxSettingsKind>;
export const InboxSettingsId = str<InboxSettingsId>();

/** The default summary instructions, used while the settings' prompt is empty. */
export const DEFAULT_PROMPT = `Summarize the saved link's content for its owner, who saved it to read later.
Write the entire summary, including headings and labels, in the content's primary language. Never switch to another language unless the owner explicitly asks.
Use short Markdown: 3-5 bullets with the key points, one line with the main claim or argument, and one line on why it is interesting, useful or controversial.
If the content is an X/Twitter post, name the author and include what any quoted post or community note says.
Be faithful to the source; never invent facts it doesn't contain. If the content looks incomplete or blocked, say so in one line instead of guessing.`;

/** The app-facing inbox object at v1: every link, newest first, and saving a new one. Owner-only on the page. */
export const InboxV1 = linkInboxPlugin.remote("inbox", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { links: listOf(LinkRow) },
	methods: {
		/** Saves a link (the pipeline fetches and summarizes it); answers its thing id. */
		add: method(obj({ url: LinkUrl, note: opt(str({ max: NOTE_MAX })) }), obj({ link: LinkId })),
	},
});

/** Inbox v2 adds server-side full-summary search without breaking an open v1 page's list or capture. */
export const Inbox = evolve(InboxV1, (e) => e.addMethod("search", obj({ query: str({ max: 200 }) }), arr(LinkId)));
