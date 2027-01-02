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
import { COMMENTS_MAX, Comment, Explanation, PointOf, PointState, Settled, Viewed } from "./contract.ts";
import { pullsPlugin } from "./plugin.ts";

const Pin = obj({ repository: str(), folder: str() });
/** What is kept of a pull request in its own row, and how far the owner is with it. */
const KEPT = { comments: arr(Comment), viewed: arr(Viewed), session: union([WorkspaceId, nul()]) };
const Kept = obj(KEPT);
type Kept = Static<typeof Kept>;
const REACHED = { settled: arr(PointState), sentTo: union([str(), nul()]) };
const Reached = obj(REACHED);
type Reached = Static<typeof Reached>;
const NOTHING: Kept = { comments: [], viewed: [], session: null };
/** Points of earlier commits pile up: the ones settled last are kept. */
const SETTLED_MAX = 500;

/** `pull` is `owner/name#number`. */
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
/** The points the owner settled, and the newest commit when comments were last sent. */
const Progress = pullsPlugin.table("progress", {
	version: 1,
	columns: { pull: str(), settled: json(arr(PointState), { version: 1 }), sent_to: opt(str()) },
	key: ["pull"],
});
const Ignored = pullsPlugin.table("ignored-checks", {
	version: 1,
	columns: { repository: str(), check: str() },
	key: ["repository", "check"],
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
		review: method(obj({ pull: str() }), obj({ ...KEPT, ...REACHED })),
		/** Settles a point, or opens it again with no state. */
		settle: method(obj({ pull: str(), point: PointOf, state: union([Settled, nul()]) }), nul()),
		ignored: method(obj({ repository: str() }), arr(str())),
		ignore: method(obj({ repository: str(), check: str(), ignored: bool() }), nul()),
		/** Adds a draft; false when the pull request has as many comments as it keeps. */
		add: method(obj({ pull: str(), comment: Comment }), bool()),
		/** Changes a draft's words; a sent comment stays as it was sent. */
		edit: method(obj({ pull: str(), id: str(), body: str() }), nul()),
		remove: method(obj({ pull: str(), id: str() }), nul()),
		/** Marks as sent the drafts that still say what was sent: one edited meanwhile stays a draft. */
		sent: method(obj({ pull: str(), comments: arr(Comment), at: EpochMs, headSha: str() }), nul()),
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
		const progress = self.table(Progress);
		const ignored = self.table(Ignored);
		const read = async (tx: Tx, pull: string): Promise<Kept> => {
			const row = await tx.get(reviews, { pull });
			return row === undefined
				? NOTHING
				: { comments: row.comments, viewed: row.viewed, session: row.session ?? null };
		};
		const write = (tx: Tx, pull: string, { comments, viewed, session }: Kept) =>
			tx.put(reviews, { pull, comments, viewed, ...(session === null ? {} : { session }) });
		const reached = async (tx: Tx, pull: string): Promise<Reached> => {
			const row = await tx.get(progress, { pull });
			return { settled: row?.settled ?? [], sentTo: row?.sent_to ?? null };
		};
		const reach = (tx: Tx, pull: string, { settled, sentTo }: Reached) =>
			tx.put(progress, { pull, settled, ...(sentTo === null ? {} : { sent_to: sentTo }) });
		/** Removes `repository`'s pin, however its name was written: GitHub's names ignore case. */
		const dropPin = async (tx: Tx, repository: string) => {
			const name = repository.toLowerCase();
			const same: string[] = [];
			for await (const row of tx.rows(pins, query(Pins)))
				if (row.repository.toLowerCase() === name) same.push(row.repository);
			for (const one of same) tx.delete(pins, { repository: one });
		};
		return {
			review: ({ pull }, ctx) =>
				self.tx(async (tx) => ({ ...(await read(tx, pull)), ...(await reached(tx, pull)) }), ctx),
			settle: ({ pull, point, state }, ctx) =>
				self.tx(async (tx) => {
					const now = await reached(tx, pull);
					const others = now.settled.filter((one) => one.id !== point.id);
					const settled = state === null ? others : [...others, { ...point, state }].slice(-SETTLED_MAX);
					reach(tx, pull, { ...now, settled });
					return null;
				}, ctx),
			ignored: ({ repository }, ctx) =>
				self.tx(async (tx) => {
					const found: string[] = [];
					for await (const row of tx.rows(ignored, query(Ignored)))
						if (row.repository === repository) found.push(row.check);
					return found;
				}, ctx),
			ignore: ({ repository, check, ignored: isIgnored }, ctx) =>
				self.tx(async (tx) => {
					if (isIgnored) tx.put(ignored, { repository, check });
					else tx.delete(ignored, { repository, check });
					return null;
				}, ctx),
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
			sent: ({ pull, comments: went, at, headSha }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					const comments = now.comments.map((one) =>
						one.sentAt === null && went.some(({ id, body }) => id === one.id && body === one.body)
							? { ...one, sentAt: at }
							: one,
					);
					write(tx, pull, { ...now, comments });
					reach(tx, pull, { ...(await reached(tx, pull)), sentTo: headSha });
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
					await dropPin(tx, row.repository);
					tx.put(pins, row);
					return null;
				}, ctx),
			unpin: ({ repository }, ctx) =>
				self.tx(async (tx) => {
					await dropPin(tx, repository);
					return null;
				}, ctx),
		};
	});
}
