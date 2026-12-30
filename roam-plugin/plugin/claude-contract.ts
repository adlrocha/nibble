// Native Claude Code sessions in Pi Roam. The CLI owns every runtime fact; the thing's input carries only the stable
// conversation id used to reconcile roster rows with Pi entries.
import {
	admin,
	anyOf,
	arr,
	defineSummary,
	type IdOf,
	int,
	marked,
	method,
	obj,
	opt,
	Server,
	type Static,
	str,
	unread,
} from "@earendil-works/pi-roam/v1";
import { ReadAt } from "@earendil-works/pi-roam/v1/sessions";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

export const ClaudeConversationView = nibblePlugin.view("claude-conversation");
export const ClaudeTerminalView = nibblePlugin.view("claude-terminal");

/** A native background session as the dashboard presents it. Unknown future states remain displayable. */
export const ClaudeRecord = obj({
	id: str(),
	sessionId: str(),
	cwd: str(),
	name: str(),
	state: str(),
	startedAt: int({ min: 0 }),
	status: opt(str()),
	waitingFor: opt(str()),
	revision: int({ min: 0 }),
	activityAt: int({ min: 0 }),
	answeredAt: int({ min: 0 }),
});
export type ClaudeRecord = Static<typeof ClaudeRecord>;

/** One presentation record from Claude's version-tolerant JSONL reader. */
export const ClaudeMessage = obj({
	id: str(),
	role: str(),
	text: str(),
	timestamp: opt(str()),
	tool: opt(str()),
});
export type ClaudeMessage = Static<typeof ClaudeMessage>;

export const ClaudeArchivedRecord = obj({
	sessionId: str(),
	name: str(),
	cwd: str(),
	startedAt: int({ min: 0 }),
	state: str(),
});
export type ClaudeArchivedRecord = Static<typeof ClaudeArchivedRecord>;

export const ClaudeTranscriptPage = obj({
	messages: arr(ClaudeMessage),
	branch: str(),
	nextBeforeId: opt(str()),
});

const ClaudeSummary = defineSummary({
	version: 1,
	schema: obj({ answeredAt: int({ min: 0 }) }),
	fields: ["answeredAt"],
});

/** A native Claude conversation. Only owners may read transcripts or control the host's Claude installation. */
export const ClaudeSessionKind = nibblePlugin.thing("claude-session-v2", {
	version: 1,
	input: obj({ sessionId: str({ min: 1 }) }),
	summary: ClaudeSummary,
	state: { record: ClaudeRecord },
	methods: {
		transcript: method(obj({ beforeId: opt(str()) }), ClaudeTranscriptPage),
		resume: method(obj({ prompt: str({ min: 1, max: 50_000 }) })),
		stop: method(),
		archive: method(),
		attach: method(obj({}), obj({ url: str() })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["record", "transcript"],
			atLeast: admin,
		},
		write: {
			label: messages.message("tickWrite"),
			for: "people",
			gives: ["read", "resume", "stop", "archive", "attach"],
			atLeast: admin,
		},
	},
});
export type ClaudeSessionId = IdOf<typeof ClaudeSessionKind>;
export const ClaudeSessionId = str<ClaudeSessionId>();

/** Claude sessions with an unread response, an input-needed turn, or a manual unread mark. */
export const ClaudeUnreadSessions = nibblePlugin.selection("claude-unread-sessions", {
	kinds: [ClaudeSessionKind],
	depth: "below",
	where: anyOf(
		marked({ name: "nibble.unread.manually-unread" }, true),
		unread(ReadAt, ClaudeSummary.field("answeredAt")),
	),
	sort: [{ by: "touchedAt", dir: "desc" }],
});

const ClaudeStartArgs = obj({
	folder: str({ min: 1, max: 4096 }),
	prompt: str({ min: 1, max: 50_000 }),
	name: opt(str({ max: 200 })),
});
const ClaudeResumeArgs = obj({ sessionId: str(), prompt: str({ min: 1, max: 50_000 }) });
const ClaudeStopArgs = obj({ sessionId: str() });
const ClaudeRestoreArgs = obj({ sessionId: str() });

/** The one host-lifetime reconciler shared by every owner and thing. Only trusted server code reaches it directly. */
export const ClaudeDirectory = nibblePlugin.local("claude-directory", {
	version: 1,
	params: {},
	members: {
		records: arr(ClaudeRecord),
		archived: arr(ClaudeArchivedRecord),
		start: method(ClaudeStartArgs, ClaudeSessionId),
		resume: method(ClaudeResumeArgs),
		stop: method(ClaudeStopArgs),
		archive: method(ClaudeStopArgs),
		restore: method(ClaudeRestoreArgs, ClaudeSessionId),
	},
});

/** Starts native sessions in Pi. Kept separate from the things because discovery alone creates their entries. */
export const ClaudeController = nibblePlugin.remote("claude-controller", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { records: arr(ClaudeRecord), archived: arr(ClaudeArchivedRecord) },
	methods: {
		start: method(ClaudeStartArgs, ClaudeSessionId),
		resume: method(ClaudeResumeArgs),
		stop: method(ClaudeStopArgs),
		archive: method(ClaudeStopArgs),
		restore: method(ClaudeRestoreArgs, ClaudeSessionId),
	},
});
