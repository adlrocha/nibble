// Claude Code as a model of Pi's. A session whose model is one of these is an ordinary Pi session, with Pi's own list,
// archive, unread marks and search; Claude Code runs its turns itself, in a native session of its own.
import {
	admin,
	arr,
	bool,
	type IdOf,
	int,
	type JsonObject,
	method,
	nul,
	obj,
	oneOf,
	Server,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { THINKING_LEVELS, type ThinkingLevel } from "@earendil-works/pi-roam/v1/harness";
import { type ModelId, type ModelInfo, ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

/**
 * How new sessions are allowed to act, by the names `claude --help` has for `--permission-mode` (2.1.357: `manual` is the
 * one that asks first; `default` isn't among them). `own`, as Claude Code's own settings say. The mode that never asks is left out on
 * purpose; whoever wants it sets it in Claude Code.
 */
export const PERMISSION_MODES = ["own", "manual", "acceptEdits", "auto", "plan"] as const;
export const PermissionMode = oneOf(...PERMISSION_MODES);
export type PermissionMode = Static<typeof PermissionMode>;

export const ClaudeSettings = obj({
	permissions: PermissionMode,
	/** Whether sessions started in a terminal show up as chats. */
	mirrors: bool(),
	/** Whether it is offered in a Pi with no other models, whose new chats it then becomes the model of. */
	alone: bool(),
});
export type ClaudeSettings = Static<typeof ClaudeSettings>;
export const FIRST_SETTINGS: ClaudeSettings = { permissions: "own", mirrors: true, alone: false };

export const ClaudeProvider = nibblePlugin.thing("claude-provider", {
	implements: ModelProvider,
	version: 1,
	state: { settings: ClaudeSettings },
	methods: { setSettings: method(ClaudeSettings) },
	ticks: {
		look: { label: messages.message("tickLook"), for: "people", gives: ["settings"], atLeast: viewer },
		change: { label: messages.message("tickChange"), for: "people", gives: ["look", "setSettings"], atLeast: admin },
	},
	input: obj({}),
});
export type ClaudeProviderId = IdOf<typeof ClaudeProvider>;
export const ClaudeProviderId = str<ClaudeProviderId>();

export const CLAUDE_TYPE = "nibble-claude-code" as ProviderTypeId;
export const CLAUDE_API = "nibble-claude-code";
export const CLAUDE_NAME = "Claude Code";
/** What a request carries from the server: the settings, and the device Claude Code is on. */
export const SETTINGS_ENV = "NIBBLE_CLAUDE_SETTINGS";
export type CarriedSettings = ClaudeSettings & { readonly device: string };

const EFFORTS: ThinkingLevel[] = ["low", "medium", "high", "xhigh", "max"];
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** Claude Code makes room in its context itself; Pi must never try to. */
const CONTEXT_WINDOW = 1_000_000;

/** The models by Claude Code's own aliases, which always name the newest; `default`: the one it is set to. */
const MODELS = [
	{ id: "default", name: CLAUDE_NAME },
	{ id: "fable", name: `${CLAUDE_NAME}: Fable` },
	{ id: "opus", name: `${CLAUDE_NAME}: Opus` },
	{ id: "sonnet", name: `${CLAUDE_NAME}: Sonnet` },
	{ id: "haiku", name: `${CLAUDE_NAME}: Haiku` },
] as const;
export const DEFAULT_MODEL = "default" as ModelId;

const levelsOf = (id: string): ThinkingLevel[] => (id === "default" || id === "haiku" ? ["off"] : EFFORTS);

export const CLAUDE_MODELS: readonly ModelInfo[] = MODELS.map(({ id, name }) => ({
	model: id as ModelId,
	name,
	reasoning: levelsOf(id).length > 1,
	thinkingLevels: levelsOf(id),
	contextWindow: CONTEXT_WINDOW,
	cost: FREE,
}));

/** A model as pi-ai defines one; `undefined`: not one of these. */
export function definitionOf(model: string): JsonObject | undefined {
	const found = MODELS.find(({ id }) => id === model);
	if (found === undefined) return undefined;
	const levels = levelsOf(found.id);
	return {
		id: found.id,
		name: found.name,
		api: CLAUDE_API,
		provider: CLAUDE_TYPE,
		baseUrl: "process://claude",
		reasoning: levels.length > 1,
		thinkingLevelMap: Object.fromEntries(
			THINKING_LEVELS.map((level) => [level, levels.includes(level) ? level : null]),
		),
		input: ["text"],
		cost: { ...FREE },
		contextWindow: CONTEXT_WINDOW,
		maxTokens: 64_000,
	};
}

/**
 * The tool whose calls are Claude's own steps: Pi shows them and asks for them, Claude makes them. One is the plugin's:
 * where to work, before Claude starts (`claude-folder.ts`).
 */
export const STEP_TOOL = "claude__step";

/** The longest text of an ask that is shown. */
export const DETAIL_MAX = 60_000;

export const QUESTION_MAX = 4_000;
export const HEADER_MAX = 200;
export const LABEL_MAX = 1_000;

const AskedQuestion = obj({
	question: str({ max: QUESTION_MAX }),
	header: str({ max: HEADER_MAX }),
	many: bool(),
	options: arr(obj({ label: str({ max: LABEL_MAX }), about: str({ max: QUESTION_MAX }) })),
});
export type AskedQuestion = Static<typeof AskedQuestion>;

/** Claude asks before it goes on: for permission, about its plan, or a question of its own. */
export const ClaudeAsks = nibblePlugin.request("claude-asks", {
	version: 1,
	input: obj({
		kind: oneOf("permission", "plan", "questions"),
		title: str({ max: 400 }),
		detail: str({ max: DETAIL_MAX }),
		questions: arr(AskedQuestion),
	}),
	answer: obj({
		allow: bool(),
		/** What a person adds: why not, or what to change. */
		note: str({ max: 20_000 }),
		/** One for each question. */
		answers: arr(str({ max: 20_000 })),
	}),
	// Its answer runs commands as this machine's user: not for everybody who may write in a chat.
	answeredBy: { atLeast: admin },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("asksTitle"),
	describe: ({ title }) => title,
	waiting: "Waiting for a person to answer Claude",
});
export type ClaudeAsked = Static<typeof ClaudeAsks.input>;
export type ClaudeAnswered = Static<typeof ClaudeAsks.answer>;

/** A native session and the chat that shows it. */
export const ClaudeLink = obj({
	sessionId: str({ max: 100 }),
	workspace: WorkspaceId,
	/** How much of its transcript the chat has, in bytes. */
	through: int({ min: 0 }),
	/** Whether it is the chat's own; false for a fork's or a subagent's, and one the chat has left. */
	isMain: bool(),
	/** Deleted in Pi: never shown again. */
	isGone: bool(),
	/** The history before `through` isn't all in the chat yet. */
	isPending: bool(),
});
export type ClaudeLink = Static<typeof ClaudeLink>;

/** A chat's worker reads which native session it was given, and tells which ones it works with. */
export const ClaudeLinks = nibblePlugin.remote("claude-links", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		/**
		 * Something is about to be typed into the chat's native session. Answers with the message the server put into the
		 * chat because it was typed in the terminal: that one must never be typed again.
		 */
		hold: method(obj({}), obj({ typed: union([str(), nul()]) })),
		mine: method(obj({}), union([ClaudeLink, nul()])),
		keep: method(obj({ sessionId: str({ min: 1, max: 100 }), through: int({ min: 0 }), isMain: bool() })),
	},
});

/** A chat the server brought in, and since when: what came before then was read in the terminal. */
export const NewChat = obj({ workspace: WorkspaceId, at: int({ min: 0 }) });
export type NewChat = Static<typeof NewChat>;

/**
 * Chats that still need their first read mark. Pi never shows a chat without one as unread, and only a person's own page
 * may set it.
 */
export const ClaudeNewChats = nibblePlugin.remote("claude-new-chats", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { chats: arr(NewChat) },
	methods: { marked: method(obj({ workspace: WorkspaceId })) },
});

const OLD_SESSION = { version: 1, input: obj({ sessionId: str({ min: 1 }) }), state: {}, ticks: {} } as const;
/** The old dashboards' entries, the first one's and the last one's, which Pi keeps: some are fixed. It lists nothing that allows nothing. */
export const FirstClaudeSession = nibblePlugin.thing("claude-session", OLD_SESSION);
export const OldClaudeSession = nibblePlugin.thing("claude-session-v2", OLD_SESSION);
