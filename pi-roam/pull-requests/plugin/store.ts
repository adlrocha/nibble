// What the owner did here, kept across restarts: added repositories, each pull request's comments, viewed marks and
// review chat, and the last explanation of each. Server code of this plugin only; it checks no caller.
import {
	arr,
	bool,
	EpochMs,
	type FacetHost,
	json,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	query,
	type Static,
	str,
	type Tx,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { COMMENTS_MAX, Comment, Explanation } from "./contract.ts";
import { pullsPlugin } from "./plugin.ts";

const Viewed = obj({ path: str(), digest: str() });
/** A pull request's row; `pull` is `owner/name#number`. */
const Kept = obj({ comments: arr(Comment), viewed: arr(Viewed), session: union([WorkspaceId, nul()]) });
type Kept = Static<typeof Kept>;
const Pin = obj({ repository: str(), folder: str() });
const NOTHING: Kept = { comments: [], viewed: [], session: null };

const Reviews = pullsPlugin.table("reviews", {
	version: 1,
	columns: {
		pull: str(),
		comments: json(arr(Comment), { version: 1 }),
		viewed: json(arr(Viewed), { version: 1 }),
		session: opt(WorkspaceId),
	},
	key: ["pull"],
});
const Explanations = pullsPlugin.table("explanations", {
	version: 1,
	columns: { pull: str(), explanation: json(Explanation, { version: 1 }) },
	key: ["pull"],
});
const Pins = pullsPlugin.table("pins", {
	version: 1,
	columns: { repository: str(), folder: str() },
	key: ["repository"],
});

export const PullsStore = pullsPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		review: method(obj({ pull: str() }), Kept),
		/** Adds a draft; false when the pull request has as many comments as it keeps. */
		add: method(obj({ pull: str(), comment: Comment }), bool()),
		/** Changes a draft's words; a sent comment stays as it was sent. */
		edit: method(obj({ pull: str(), id: str(), body: str() }), nul()),
		remove: method(obj({ pull: str(), id: str() }), nul()),
		/** Marks as sent the drafts that still say what was sent: one edited meanwhile stays a draft. */
		sent: method(obj({ pull: str(), comments: arr(Comment), at: EpochMs }), nul()),
		setViewed: method(obj({ pull: str(), path: str(), digest: str(), viewed: bool() }), nul()),
		setSession: method(obj({ pull: str(), session: WorkspaceId }), nul()),
		explanation: method(obj({ pull: str() }), union([Explanation, nul()])),
		explained: method(obj({ pull: str(), explanation: Explanation }), nul()),
		pins: method(obj({}), arr(Pin)),
		pin: method(Pin, nul()),
		unpin: method(obj({ repository: str() }), nul()),
	},
});

/** Serves `PullsStore` on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(PullsStore, (_params, self) => {
		const reviews = self.table(Reviews);
		const explanations = self.table(Explanations);
		const pins = self.table(Pins);
		const read = async (tx: Tx, pull: string): Promise<Kept> => {
			const row = await tx.get(reviews, { pull });
			return row === undefined
				? NOTHING
				: { comments: row.comments, viewed: row.viewed, session: row.session ?? null };
		};
		const write = (tx: Tx, pull: string, { comments, viewed, session }: Kept) =>
			tx.put(reviews, { pull, comments, viewed, ...(session === null ? {} : { session }) });
		return {
			review: ({ pull }, ctx) => self.tx((tx) => read(tx, pull), ctx),
			add: ({ pull, comment }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					if (now.comments.length >= COMMENTS_MAX) return false;
					write(tx, pull, { ...now, comments: [...now.comments, comment] });
					return true;
				}, ctx),
			edit: ({ pull, id, body }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					const comments = now.comments.map((one) =>
						one.id === id && one.sentAt === null ? { ...one, body } : one,
					);
					write(tx, pull, { ...now, comments });
					return null;
				}, ctx),
			remove: ({ pull, id }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					write(tx, pull, { ...now, comments: now.comments.filter((one) => one.id !== id) });
					return null;
				}, ctx),
			sent: ({ pull, comments: went, at }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					const comments = now.comments.map((one) =>
						one.sentAt === null && went.some(({ id, body }) => id === one.id && body === one.body)
							? { ...one, sentAt: at }
							: one,
					);
					write(tx, pull, { ...now, comments });
					return null;
				}, ctx),
			setViewed: ({ pull, path, digest, viewed }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					const others = now.viewed.filter((one) => one.path !== path);
					write(tx, pull, { ...now, viewed: viewed ? [...others, { path, digest }] : others });
					return null;
				}, ctx),
			setSession: ({ pull, session }, ctx) =>
				self.tx(async (tx) => {
					write(tx, pull, { ...(await read(tx, pull)), session });
					return null;
				}, ctx),
			explanation: ({ pull }, ctx) =>
				self.tx(async (tx) => (await tx.get(explanations, { pull }))?.explanation ?? null, ctx),
			explained: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(explanations, row);
					return null;
				}, ctx),
			pins: (_args, ctx) =>
				self.tx(async (tx) => {
					const found: Static<typeof Pin>[] = [];
					for await (const { repository, folder } of tx.rows(pins, query(Pins)))
						found.push({ repository, folder });
					return found;
				}, ctx),
			pin: (row, ctx) =>
				self.tx(async (tx) => {
					tx.put(pins, row);
					return null;
				}, ctx),
			unpin: (row, ctx) =>
				self.tx(async (tx) => {
					tx.delete(pins, row);
					return null;
				}, ctx),
		};
	});
}
