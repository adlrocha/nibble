// Nibble's searchable history and native recovery into a session worker's Durable conversation.
import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./claude-messages.ts";
import { nibblePlugin } from "./plugin.ts";

/** The global session-history app. */
export const NibbleSessionsApp = nibblePlugin.app("history");

export const SessionAgent = oneOf("claude", "pi", "omp", "roam");
export type SessionAgent = Static<typeof SessionAgent>;

/** A ranked nibble session. Paths and host folders are resolved by nibble, never supplied by the browser. */
export const NibbleSession = obj({
	agent: SessionAgent,
	sessionId: str(),
	title: str(),
	summary: str(),
	workspace: union([str(), nul()]),
	hostWorkspace: union([str(), nul()]),
	updatedAt: union([str(), nul()]),
	sizeBytes: int({ min: 0 }),
	/** The Pi chat that has this session already. */
	chat: union([WorkspaceId, nul()]),
	matches: opt(
		obj({
			summary: bool(),
			title: bool(),
			bodyCount: int({ min: 0 }),
		}),
	),
});
export type NibbleSession = Static<typeof NibbleSession>;

/** `steps`: how many tool calls stand in this line together, with what came of them. */
export const PreviewMessage = obj({ role: str(), text: str(), steps: opt(int({ min: 0 })) });
export const SessionPreview = obj({
	messages: arr(PreviewMessage),
	truncated: bool(),
	warnings: arr(str()),
});

export const RecoveryResult = obj({ session: WorkspaceId, entries: int({ min: 0 }), warnings: arr(str()) });

/** Owner-only access to this machine's nibble history and recovery. */
export const NibbleCatalog = nibblePlugin.remote("catalog", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		search: method(obj({ query: str({ max: 1000 }), limit: int({ min: 1, max: 200 }) }), arr(NibbleSession)),
		preview: method(obj({ sessionId: str({ min: 1 }) }), SessionPreview),
		recover: method(obj({ sessionId: str({ min: 1 }) }), RecoveryResult),
	},
});

export const ImportedEntry = obj({
	sourceId: str(),
	kind: oneOf("pi.user", "pi.assistant", "pi.tool-result", "pi.compaction", "nibble.sessions.context"),
	model: opt(arr(unknown())),
	firstKeptId: opt(str()),
	edits: opt(
		arr(
			obj({
				targetId: str(),
				action: oneOf("omit", "replace"),
				message: opt(unknown()),
			}),
		),
	),
});

/** A new session's one-shot import endpoint. Structured entries cross it; host paths never do. */
export const SessionImporter = nibblePlugin.remote("session-importer", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: {
		/** `resumes`: a session with only the first of these entries gets the rest. */
		write: method(
			obj({ entries: arr(ImportedEntry), resumes: opt(bool()) }),
			obj({ entries: int({ min: 0 }), warnings: arr(str()) }),
		),
	},
	ticks: {
		configure: { label: messages.message("tickRecover"), gives: ["write"] },
	},
});
