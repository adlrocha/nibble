// Which chat a session of nibble's history was recovered into, so that it is opened the next time instead of copied again.
import {
	arr,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	queries,
	query,
	str,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { nibblePlugin } from "./plugin.ts";

const ALL = 10_000;
const Recovery = obj({ sessionId: str(), workspace: WorkspaceId });

export const RecoveryStore = nibblePlugin.local("recovery-store", {
	version: 1,
	params: {},
	members: {
		rows: queries(Recovery, { all: obj({}) }),
		list: method(obj({}), arr(Recovery)),
		/** The newest recovery of a session stands. */
		put: method(Recovery),
	},
});

const Recoveries = nibblePlugin.table("recoveries", {
	version: 1,
	columns: { sessionId: str(), workspace: WorkspaceId },
	key: ["sessionId"],
});

export function serveRecoveryStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RecoveryStore, (_params, self) => {
		const table = self.table(Recoveries);
		const rows = self.queries(
			table,
			{ map: (row) => ({ ...row }), reads: ["sessionId", "workspace"] },
			{ all: (_args: Record<string, never>) => query(Recoveries) },
		);
		return {
			rows,
			list: async (_args, ctx) => (await rows.all.page({}, ALL, ctx)).items,
			put: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(table, row);
					return null;
				}, ctx),
		};
	});
}
