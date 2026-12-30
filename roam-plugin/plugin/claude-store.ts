// Which Pi session stands for which native Claude session. Neither state nor transcript is copied here.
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
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ClaudeLink, NewChat, OldClaudeSessionId } from "./claude-contract.ts";
import { nibblePlugin } from "./plugin.ts";

/** More native sessions than anyone keeps. */
const ALL = 10_000;
const OldEntry = obj({ thing: OldClaudeSessionId, sessionId: str() });

export const ClaudeStore = nibblePlugin.local("claude-store-v2", {
	version: 3,
	params: {},
	members: {
		links: queries(ClaudeLink, {
			ofWorkspace: obj({ workspace: WorkspaceId }),
			all: obj({}),
		}),
		/** The native session that is a chat's own. */
		of: method(obj({ workspace: WorkspaceId }), union([ClaudeLink, nul()])),
		list: method(obj({}), arr(ClaudeLink)),
		put: method(ClaudeLink),
		/** Chats without their first read mark. */
		fresh: arr(NewChat),
		bring: method(NewChat),
		marked: method(obj({ workspace: WorkspaceId })),
		old: queries(OldEntry, { all: obj({}) }),
		forgetOld: method(OldEntry),
		/** Native sessions the old dashboard had archived. */
		oldArchived: queries(obj({ sessionId: str() }), { all: obj({}) }),
	},
});

/** What the first dashboard kept, under a name of its own. */
export const FirstClaudeStore = nibblePlugin.local("claude-store", {
	version: 2,
	params: {},
	members: { old: queries(OldEntry, { all: obj({}) }), forgetOld: method(OldEntry) },
});

const Links = nibblePlugin.table("claude-links", {
	version: 1,
	columns: {
		sessionId: str(),
		workspace: WorkspaceId,
		through: int(),
		isMain: bool(),
		isGone: bool(),
		isPending: bool(),
	},
	key: ["sessionId"],
	indexes: { by_workspace: ["workspace"] },
});
const NewChats = nibblePlugin.table("claude-new-chats", {
	version: 1,
	columns: { workspace: WorkspaceId, at: int() },
	key: ["workspace"],
});
const OldSessions = nibblePlugin.table("claude-sessions-v2", {
	version: 1,
	columns: { thing: OldClaudeSessionId, sessionId: str() },
	key: ["thing"],
	indexes: { by_session: ["sessionId"] },
});
const FirstSessions = nibblePlugin.table("claude-sessions", {
	version: 1,
	columns: { thing: OldClaudeSessionId, sessionId: str() },
	key: ["thing"],
	indexes: { by_session: ["sessionId"] },
});
const OldArchive = nibblePlugin.table("claude-archive-v2", {
	version: 1,
	columns: { sessionId: str(), name: str(), cwd: str(), startedAt: int(), state: str() },
	key: ["sessionId"],
});

export function serveClaudeStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(FirstClaudeStore, (_params, self) => {
		const old = self.table(FirstSessions);
		return {
			old: self.queries(
				old,
				{ map: (row) => ({ ...row }), reads: ["thing", "sessionId"] },
				{ all: (_args: Record<string, never>) => query(FirstSessions) },
			),
			forgetOld: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(old, { thing });
					return null;
				}, ctx),
		};
	});
	host.serve(ClaudeStore, (_params, self) => {
		const links = self.table(Links);
		const old = self.table(OldSessions);
		const newChats = self.table(NewChats);
		const archive = self.table(OldArchive);
		const implementation: Implementation<typeof ClaudeStore, Ctx<PiRoamPrincipal>> = {
			links: self.queries(
				links,
				{
					map: (row) => ({ ...row }),
					reads: ["sessionId", "workspace", "through", "isMain", "isGone", "isPending"],
				},
				{
					ofWorkspace: ({ workspace }: { workspace: WorkspaceId }) =>
						query(Links).where((row) => eq(row.workspace, workspace)),
					all: (_args: Record<string, never>) => query(Links),
				},
			),
			of: async ({ workspace }, ctx) =>
				(await implementation.links.ofWorkspace.page({ workspace }, ALL, ctx)).items.find(({ isMain }) => isMain) ??
				null,
			list: async (_args, ctx) => (await implementation.links.all.page({}, ALL, ctx)).items,
			fresh: self.query(newChats, query(NewChats), ALL),
			bring: (chat, ctx) =>
				self.tx(async (tx) => {
					tx.put(newChats, chat);
					return null;
				}, ctx),
			marked: ({ workspace }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(newChats, { workspace });
					return null;
				}, ctx),
			put: async (link, ctx) => {
				const before = link.isMain ? await implementation.of({ workspace: link.workspace }, ctx) : null;
				return self.tx(async (tx) => {
					// A chat's own link outlives what another conversation tells of the same session.
					const kept = await tx.get(links, { sessionId: link.sessionId });
					if (!link.isMain && kept?.isMain === true && !kept.isGone) return null;
					if (before !== null && before.sessionId !== link.sessionId) tx.put(links, { ...before, isMain: false });
					tx.put(links, link);
					return null;
				}, ctx);
			},
			old: self.queries(
				old,
				{ map: (row) => ({ ...row }), reads: ["thing", "sessionId"] },
				{ all: (_args: Record<string, never>) => query(OldSessions) },
			),
			forgetOld: ({ thing }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(old, { thing });
					return null;
				}, ctx),
			oldArchived: self.queries(
				archive,
				{ map: ({ sessionId }) => ({ sessionId }), reads: ["sessionId"] },
				{ all: (_args: Record<string, never>) => query(OldArchive) },
			),
		};
		return implementation;
	});
}
