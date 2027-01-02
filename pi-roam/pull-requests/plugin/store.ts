// What the owner did here, kept across restarts: added repositories, each pull request's comments, viewed marks and
// review chat, and the last explanation of each. Server code of this plugin only; it checks no caller.
import {
	arr,
	bool,
	EpochMs,
	eq,
	evolveTable,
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
import { lastSentTo } from "./review.ts";
import { ExplanationsV1, ReviewsV1 } from "./store-v1.ts";

const Pin = obj({ repository: str(), folder: str() });
/** What is kept of a pull request in its own row, and how far the owner is with it. */
const KEPT = { comments: arr(Comment), viewed: arr(Viewed), session: union([WorkspaceId, nul()]) };
const Kept = obj(KEPT);
type Kept = Static<typeof Kept>;
/** A send not known to have arrived: its request and the newest commit when it was first tried. */
const Sending = obj({ request: str(), headSha: str() });
const REACHED = { settled: arr(PointState), sentTo: union([str(), nul()]) };
const Reached = obj({ ...REACHED, sending: union([Sending, nul()]) });
type Reached = Static<typeof Reached>;
const NOTHING: Kept = { comments: [], viewed: [], session: null };
/** Points of earlier commits pile up: the ones settled last are kept. */
const SETTLED_MAX = 500;

// What a table stores is never edited in place: a store of an earlier version then refuses to open, and with it the
// whole app. A change is a new version, and the version before stays (`store-v1.ts`). The store's test holds every
// shape that shipped.

/** `pull` is `owner/name#number`. Version 2: comments on the whole pull request, and the point a comment is about. */
export const Reviews = evolveTable(ReviewsV1, (t) =>
	t.json("comments", json(arr(Comment), { version: 2, migrate: (old) => old as Static<typeof Comment>[] })),
);
/** Version 2: the diagram. */
export const Explanations = evolveTable(ExplanationsV1, (t) =>
	t.json("explanation", json(Explanation, { version: 2, migrate: (old) => old as Static<typeof Explanation> })),
);
/** The points the owner settled, and the newest commit when comments were last sent. */
export const Progress = pullsPlugin.table("progress", {
	version: 1,
	columns: {
		pull: str(),
		settled: json(arr(PointState), { version: 1 }),
		sent_to: opt(str()),
		sending: opt(json(Sending, { version: 1 })),
	},
	key: ["pull"],
});
/** Checks the owner doesn't count, by the repository's name in lower case: GitHub's names ignore case. */
export const Ignored = pullsPlugin.table("ignored-checks", {
	version: 1,
	columns: { repository: str(), check: str() },
	key: ["repository", "check"],
});
export const Pins = pullsPlugin.table("pins", {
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
		/** Keeps that `request` is being sent at `headSha`; answers the commit it was first tried at. */
		sending: method(obj({ pull: str(), request: str(), headSha: str() }), str()),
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
		const readProgress = async (tx: Tx, pull: string): Promise<Reached> => {
			const row = await tx.get(progress, { pull });
			return {
				settled: row?.settled ?? [],
				sentTo: row?.sent_to ?? lastSentTo((await read(tx, pull)).comments),
				sending: row?.sending ?? null,
			};
		};
		const writeProgress = (tx: Tx, pull: string, { settled, sentTo, sending }: Reached) =>
			tx.put(progress, {
				pull,
				settled,
				...(sentTo === null ? {} : { sent_to: sentTo }),
				...(sending === null ? {} : { sending }),
			});
		const settle = async (tx: Tx, pull: string, point: PointOf, state: PointState["state"] | null) => {
			const now = await readProgress(tx, pull);
			const others = now.settled.filter((one) => one.id !== point.id);
			const settled = state === null ? others : [...others, { ...point, state }].slice(-SETTLED_MAX);
			writeProgress(tx, pull, { ...now, settled });
		};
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
				self.tx(async (tx) => {
					const { sending: _sending, ...progress } = await readProgress(tx, pull);
					return { ...(await read(tx, pull)), ...progress };
				}, ctx),
			settle: ({ pull, point, state }, ctx) =>
				self.tx(async (tx) => {
					await settle(tx, pull, point, state);
					return null;
				}, ctx),
			ignored: ({ repository }, ctx) =>
				self.tx(async (tx) => {
					const found: string[] = [];
					for await (const { check } of tx.rows(
						ignored,
						query(Ignored).where((row) => eq(row.repository, repository.toLowerCase())),
					))
						found.push(check);
					return found;
				}, ctx),
			ignore: ({ repository, check, ignored: isIgnored }, ctx) =>
				self.tx(async (tx) => {
					if (isIgnored) tx.put(ignored, { repository: repository.toLowerCase(), check });
					else tx.delete(ignored, { repository: repository.toLowerCase(), check });
					return null;
				}, ctx),
			add: ({ pull, comment }, ctx) =>
				self.tx(async (tx) => {
					const now = await read(tx, pull);
					if (now.comments.length >= COMMENTS_MAX) return false;
					write(tx, pull, { ...now, comments: [...now.comments, comment] });
					if (comment.point !== undefined) await settle(tx, pull, comment.point, "asked");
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
					const comments = now.comments.filter((one) => one.id !== id);
					write(tx, pull, { ...now, comments });
					const gone = now.comments.find((one) => one.id === id);
					const point = gone?.sentAt === null ? gone.point : undefined;
					if (point === undefined || comments.some((one) => one.point?.id === point.id)) return null;
					// Nobody was asked after all, unless the owner said since that it is fine.
					const { settled } = await readProgress(tx, pull);
					if (settled.some((one) => one.id === point.id && one.state === "asked"))
						await settle(tx, pull, point, null);
					return null;
				}, ctx),
			sending: ({ pull, request, headSha }, ctx) =>
				self.tx(async (tx) => {
					const now = await readProgress(tx, pull);
					if (now.sending?.request === request) return now.sending.headSha;
					writeProgress(tx, pull, { ...now, sending: { request, headSha } });
					return headSha;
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
					writeProgress(tx, pull, { ...(await readProgress(tx, pull)), sentTo: headSha, sending: null });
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
