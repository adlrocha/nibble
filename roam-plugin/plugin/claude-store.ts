// The small persistent mapping between Claude UUIDs and Pi thing ids. Runtime state and transcripts are not duplicated.
import {
	arr,
	bool,
	type Ctx,
	eq,
	type FacetHost,
	type Implementation,
	int,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ClaudeArchivedRecord, ClaudeSessionId } from "./claude-contract.ts";
import { nibblePlugin } from "./plugin.ts";

export const StoredClaudeSession = obj({ thing: ClaudeSessionId, sessionId: str() });
export const ClaudeStore = nibblePlugin.local("claude-store-v2", {
	version: 2,
	params: {},
	members: {
		sessions: queries(StoredClaudeSession, {
			ofThing: obj({ thing: ClaudeSessionId }),
			ofSession: obj({ sessionId: str() }),
			all: obj({}),
		}),
		find: method(obj({ sessionId: str() }), union([StoredClaudeSession, nul()])),
		findThing: method(obj({ thing: ClaudeSessionId }), union([StoredClaudeSession, nul()])),
		put: method(StoredClaudeSession),
		remove: method(obj({ thing: ClaudeSessionId })),
		list: method(obj({}), arr(StoredClaudeSession)),
		archived: queries(ClaudeArchivedRecord, { all: obj({}) }),
		archive: method(ClaudeArchivedRecord),
		restore: method(obj({ sessionId: str() })),
		isArchived: method(obj({ sessionId: str() }), bool()),
	},
});

const Sessions = nibblePlugin.table("claude-sessions-v2", {
	version: 1,
	columns: { thing: ClaudeSessionId, sessionId: str() },
	key: ["thing"],
	indexes: { by_session: ["sessionId"] },
});

const Archived = nibblePlugin.table("claude-archive-v2", {
	version: 1,
	columns: {
		sessionId: str(),
		name: str(),
		cwd: str(),
		startedAt: int(),
		state: str(),
	},
	key: ["sessionId"],
});

export function serveClaudeStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ClaudeStore, (_params, self) => {
		const sessions = self.table(Sessions);
		const archived = self.table(Archived);
		const implementation: Implementation<typeof ClaudeStore, Ctx<PiRoamPrincipal>> = {
			sessions: self.queries(
				sessions,
				{ map: ({ thing, sessionId }) => ({ thing, sessionId }), reads: ["thing", "sessionId"] },
				{
					ofThing: ({ thing }: { thing: ClaudeSessionId }) => query(Sessions).where((row) => eq(row.thing, thing)),
					ofSession: ({ sessionId }: { sessionId: string }) =>
						query(Sessions).where((row) => eq(row.sessionId, sessionId)),
					all: (_args: Record<string, never>) => query(Sessions),
				},
			),
			find: async ({ sessionId }, ctx) =>
				(await implementation.sessions.ofSession.page({ sessionId }, 1, ctx)).items[0] ?? null,
			findThing: async ({ thing }, ctx) =>
				(await implementation.sessions.ofThing.page({ thing }, 1, ctx)).items[0] ?? null,
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(sessions, row);
					return null;
				}, ctx),
			remove: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(sessions, { thing });
					return null;
				}, ctx),
			list: async (_args, ctx) => (await implementation.sessions.all.page({}, 10_000, ctx)).items,
			archived: self.queries(
				archived,
				{ map: (row) => row, reads: ["sessionId", "name", "cwd", "startedAt", "state"] },
				{ all: (_args: Record<string, never>) => query(Archived) },
			),
			archive: (record, ctx) =>
				self.tx(async (tx) => {
					tx.put(archived, record);
					return null;
				}, ctx),
			restore: ({ sessionId }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(archived, { sessionId });
					return null;
				}, ctx),
			isArchived: async ({ sessionId }, ctx) =>
				(await implementation.archived.all.page({}, 10_000, ctx)).items.some((row) => row.sessionId === sessionId),
		};
		return implementation;
	});
}
