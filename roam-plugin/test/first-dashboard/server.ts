// The first Claude dashboard, as far as an update meets it: one entry in Pi for a native session, and its row.
import {
	admin,
	constant,
	contribute,
	defineFacet,
	type IdOf,
	method,
	obj,
	plugin,
	str,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things, thingServer } from "@earendil-works/pi-roam/v1/server";

const nibble = plugin("nibble.sessions");
const words = nibble.messages({ en: { read: "Read Claude session" } });
const Session = nibble.thing("claude-session", {
	version: 1,
	input: obj({ sessionId: str({ min: 1 }) }),
	state: { sessionId: str() },
	ticks: { read: { label: words.message("read"), gives: ["sessionId"], atLeast: admin } },
});
const SessionId = str<IdOf<typeof Session>>();
const Row = obj({ thing: SessionId, sessionId: str() });
const Store = nibble.local("claude-store", { version: 1, params: {}, members: { put: method(Row) } });
const Sessions = nibble.table("claude-sessions", {
	version: 1,
	columns: { thing: SessionId, sessionId: str() },
	key: ["thing"],
	indexes: { by_session: ["sessionId"] },
});

export default defineFacet((host) => {
	thingServer(host, Session, { implement: () => ({ sessionId: constant("s") }) });
	host.serve(Store, (_params, self) => {
		const sessions = self.table(Sessions);
		return {
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(sessions, row);
					return null;
				}, ctx),
		};
	});
	contribute(host, nibble.id("first"), (self) => {
		self.onLive(async (ctx) => {
			const things = await ctx.get(Things, {});
			const { thing } = await makeThing(
				things,
				Session,
				{
					workspace: await things.pi({}, ctx),
					name: "Left behind",
					input: { sessionId: "s" },
					by: { kind: "plugin", plugin: nibble.name },
					fixed: true,
				},
				ctx,
			);
			await (await ctx.get(Store, {})).put({ thing, sessionId: "s" }, ctx);
		});
	});
});
