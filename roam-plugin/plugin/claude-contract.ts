// Native Claude Code sessions in Pi Roam. The CLI owns every runtime fact; the thing's input carries only the stable
// conversation id used to reconcile roster rows with Pi entries.
import { admin, arr, type IdOf, int, method, obj, opt, Server, type Static, str } from "@earendil-works/pi-roam/v1";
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

export const ClaudeTranscriptPage = obj({
	messages: arr(ClaudeMessage),
	nextBefore: opt(int({ min: 0 })),
});

/** A native Claude conversation. Only owners may read transcripts or control the host's Claude installation. */
export const ClaudeSessionKind = nibblePlugin.thing("claude-session", {
	version: 1,
	input: obj({ sessionId: str({ min: 1 }) }),
	state: { record: ClaudeRecord },
	methods: {
		transcript: method(obj({ before: opt(int({ min: 0 })) }), ClaudeTranscriptPage),
		resume: method(obj({ prompt: str({ min: 1, max: 50_000 }) })),
		stop: method(),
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
			gives: ["read", "resume", "stop", "attach"],
			atLeast: admin,
		},
	},
});
export type ClaudeSessionId = IdOf<typeof ClaudeSessionKind>;
export const ClaudeSessionId = str<ClaudeSessionId>();

/** Starts native sessions in Pi. Kept separate from the things because discovery alone creates their entries. */
export const ClaudeController = nibblePlugin.remote("claude-controller", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { records: arr(ClaudeRecord) },
	methods: {
		start: method(
			obj({
				folder: str({ min: 1, max: 4096 }),
				prompt: str({ min: 1, max: 50_000 }),
				name: opt(str({ max: 200 })),
			}),
			ClaudeSessionId,
		),
		resume: method(obj({ sessionId: str(), prompt: str({ min: 1, max: 50_000 }) })),
		stop: method(obj({ sessionId: str() })),
	},
});
