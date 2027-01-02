// Pull requests on Pi's server: repositories from nibble, pull requests and explanations from vert, the owner's
// comments from the store, and the chat they are sent to.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	defineFacet,
	epochNow,
	type FacetHost,
	type PiRoamPrincipal,
	PluginError,
	sessionOf,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, makeWorkspace, OneThing, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Board,
	COMMENTS_MAX,
	DAYS,
	type ExplanationNow,
	type Mark,
	type OpenPulls,
	type PullKey,
	Pulls,
	QUIET_AFTER,
	type Repository,
	type ReviewNow,
} from "./contract.ts";
import { merge } from "./github.ts";
import { explainedPoints, openPoints, stageOf } from "./needs.ts";
import { pullsPlugin } from "./plugin.ts";
import { Reads, Turns } from "./reads.ts";
import { Repositories, type Used } from "./repositories.ts";
import { requestIdOf, reviewMessage } from "./review.ts";
import { PullsStore, serveStore } from "./store.ts";
import { Vert, type WholePull } from "./vert.ts";

const MINUTE = 60_000;
/** How long an answer stands before a page's plain read asks again; Refresh asks at once. */
const FRESH = MINUTE;
/** Home's count may be older than the app's list. */
const COUNT_FRESH = 10 * MINUTE;
const COUNT_DAYS = 30;
/** One read covers every span the page offers, so that what one answer lists the next one knows. */
const DAYS_MAX = Math.max(...DAYS);
const DAY = 24 * 60 * MINUTE;
/** Pull requests kept whole in memory. */
const WHOLE_MAX = 8;
/** Programs run at once to read lists. */
const AT_ONCE = 4;
/** Agents that explain at once; the others wait their turn. */
const EXPLAIN_AT_ONCE = 2;

type ServerCtx = Ctx<PiRoamPrincipal>;

const keyOf = ({ repository, number }: PullKey) => `${repository.toLowerCase()}#${number}`;
const refuse = (short: string, text: string) => new PluginError(pullsPlugin.id(short), text);
/** Words for the owner: this plugin's failures are all theirs to read. */
const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function inWords<T>(work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (error) {
		throw refuse("failed", said(error));
	}
}

/** Serves `Pulls` on `host`, reading through `vert` and `repositories`. */
export function servePulls(
	host: FacetHost<PiRoamPrincipal>,
	vert = new Vert(),
	repositories = new Repositories(),
): void {
	serveStore(host);
	const used = new Reads<Used[]>(1);
	const lists = new Reads<OpenPulls>(200);
	const wholes = new Reads<WholePull>(WHOLE_MAX);
	const turns = new Turns(AT_ONCE);
	const explainTurns = new Turns(EXPLAIN_AT_ONCE);
	/** Explanations under way or failed, by pull request. A restart forgets them, and the page offers to ask again. */
	const explaining = new Map<string, { readonly running: boolean; readonly error: string | null }>();
	const sending = new Map<string, Promise<void>>();

	host.serve(
		Pulls,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const all = async (days: number, age: number, ctx: ServerCtx): Promise<Repository[]> => {
				const [every, pins] = await Promise.all([
					inWords(used.get("all", age, () => repositories.used(Date.now() - DAYS_MAX * DAY))),
					ctx.get(PullsStore, {}).then((store) => store.pins({}, ctx)),
				]);
				const since = Date.now() - days * DAY;
				const found = every
					.filter(({ at }) => at >= since)
					.map(({ repository, folder }) => ({ repository, folder }));
				const pinned = new Set(pins.map(({ repository }) => repository.toLowerCase()));
				const seen = new Set(found.map(({ repository }) => repository.toLowerCase()));
				return [
					...found.map((one) => ({ ...one, pinned: pinned.has(one.repository.toLowerCase()) })),
					...pins
						.filter(({ repository }) => !seen.has(repository.toLowerCase()))
						.map((one) => ({ ...one, pinned: true })),
				];
			};
			/** The checkout of a repository the owner works in. A link outlives the span the list shows. */
			const folderOf = async (repository: string, ctx: ServerCtx): Promise<string> => {
				const name = repository.toLowerCase();
				const found = (await all(DAYS_MAX, COUNT_FRESH, ctx)).find((one) => one.repository.toLowerCase() === name);
				if (found === undefined)
					throw refuse(
						"unknown-repository",
						`No session worked in ${repository}. Add its folder to the list first.`,
					);
				return found.folder;
			};
			const listOf = (folder: string, repository: string, age: number) =>
				inWords(lists.get(repository.toLowerCase(), age, () => turns.run(() => vert.pulls(folder))));
			const wholeOf = async (key: PullKey, age: number, ctx: ServerCtx) => {
				const folder = await folderOf(key.repository, ctx);
				return inWords(wholes.get(keyOf(key), age, () => vert.pull(folder, key.number)));
			};

			const explanationNow = async (key: PullKey, ctx: ServerCtx): Promise<ExplanationNow> => {
				const store = await ctx.get(PullsStore, {});
				// The state first: one that ends in between has its explanation stored already.
				const now = explaining.get(keyOf(key)) ?? { running: false, error: null };
				return { ...now, explanation: await store.explanation({ pull: keyOf(key) }, ctx) };
			};
			const startExplaining = async (key: PullKey, fresh: boolean, ctx: ServerCtx) => {
				const pull = keyOf(key);
				const folder = await folderOf(key.repository, ctx);
				if (explaining.get(pull)?.running === true) return;
				explaining.set(pull, { running: true, error: null });
				// It outlives this call and the page that asked, so it acts as the server.
				const server = runtime.value.host;
				void (async () => {
					const explanation = await explainTurns.run(() => vert.explain(folder, key.number, fresh));
					await server.root(
						async (root) => (await root.get(PullsStore, {})).explained({ pull, explanation }, root),
						BACKGROUND_CONTEXT,
					);
					explaining.delete(pull);
				})().catch((error) => explaining.set(pull, { running: false, error: said(error) }));
			};

			/** The review chat `session` while it is there and not archived. */
			const standing = async (session: WorkspaceId | null, ctx: ServerCtx): Promise<WorkspaceId | null> => {
				if (session === null) return null;
				const things = await ctx.get(Things, {});
				const [found] = await things.archivedOf({ workspaces: [session] }, ctx);
				return found === undefined || found.archived ? null : session;
			};
			const reviewNow = async (key: PullKey, ctx: ServerCtx): Promise<ReviewNow> => {
				const store = await ctx.get(PullsStore, {});
				const [kept, ignored] = await Promise.all([
					store.review({ pull: keyOf(key) }, ctx),
					store.ignored({ repository: key.repository.toLowerCase() }, ctx),
				]);
				return { ...kept, ignored, session: await standing(kept.session, ctx) };
			};
			const boardOf = async (folder: string, repository: string, age: number, ctx: ServerCtx): Promise<Board> => {
				const store = await ctx.get(PullsStore, {});
				const [open, ignored] = await Promise.all([
					listOf(folder, repository, age),
					store.ignored({ repository: repository.toLowerCase() }, ctx),
				]);
				const marks = await Promise.all(
					open.pulls.map(async ({ number, headSha }): Promise<Mark> => {
						const pull = keyOf({ repository, number });
						const [kept, explanation] = await Promise.all([
							store.review({ pull }, ctx),
							store.explanation({ pull }, ctx),
						]);
						return {
							number,
							drafts: kept.comments.filter(({ sentAt }) => sentAt === null).length,
							sentTo: kept.sentTo,
							explaining: explaining.get(pull)?.running === true,
							explainFailed: (explaining.get(pull)?.error ?? null) !== null,
							openPoints:
								explanation?.headSha === headSha
									? openPoints(explainedPoints(explanation), kept.settled).length
									: null,
						};
					}),
				);
				return { ...open, marks, ignored };
			};
			const makeChat = async (name: string, folder: string, ctx: ServerCtx): Promise<WorkspaceId> => {
				const person = ctx.principal;
				const things = await ctx.get(Things, {});
				const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
				const made = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: await things.pi({}, ctx),
						name: name.slice(0, 200),
						input: { location: { kind: "folder", location: { machine, folder } } },
						by:
							person?.kind === "person"
								? { kind: "person", person: person.person }
								: { kind: "plugin", plugin: pullsPlugin.name },
					},
					ctx,
				);
				return made.workspace;
			};
			const sendDrafts = async (key: PullKey, ctx: ServerCtx): Promise<void> => {
				const person = ctx.principal;
				if (person?.kind !== "person") throw refuse("not-a-person", "Only a person sends review comments.");
				const store = await ctx.get(PullsStore, {});
				const pullKey = keyOf(key);
				const { comments, session: last } = await store.review({ pull: pullKey }, ctx);
				const drafts = comments.filter((comment) => comment.sentAt === null);
				if (drafts.length === 0) return;
				const { pull } = await wholeOf(key, FRESH, ctx);
				const folder = await folderOf(key.repository, ctx);
				const checkout = pull.fork ? undefined : await inWords(repositories.checkout(folder, pull.head));
				let session = await standing(last, ctx);
				if (session === null) {
					session = await makeChat(
						`Review ${key.repository}#${key.number}: ${pull.title}`,
						checkout ?? folder,
						ctx,
					);
					// Kept before the send: a send that fails is tried again in the same chat.
					await store.setSession({ pull: pullKey, session }, ctx);
				}
				const to = sessionOf(session);
				await runtime.value.host.root(
					async (root) =>
						(await root.get(SessionControl, { session: to })).send(
							{
								text: reviewMessage(key.repository, pull, drafts, checkout),
								author: { kind: "person", person: person.person, name: person.name },
								requestId: requestIdOf(pullKey, drafts),
								whenBusy: "followUp",
							},
							root,
						),
					ctx,
				);
				await store.sent({ pull: pullKey, comments: drafts, at: epochNow(), headSha: pull.headSha }, ctx);
			};

			return {
				repositories: ({ days, fresh }, ctx) => all(days, fresh ? 0 : FRESH, ctx),
				pin: async ({ folder }, ctx) => {
					const named = folder.trim();
					const home = runtime.value.home;
					const found = await repositories.at(/^~(?=$|\/)/.test(named) ? join(home, named.slice(1)) : named);
					if (found === undefined)
						throw refuse("no-repository", "That folder isn't in a repository whose origin is on GitHub.");
					await (await ctx.get(PullsStore, {})).pin(found, ctx);
					return { ...found, pinned: true };
				},
				unpin: async ({ repository }, ctx) => {
					await (await ctx.get(PullsStore, {})).unpin({ repository }, ctx);
					return null;
				},
				list: async ({ repository, fresh }, ctx) =>
					boardOf(await folderOf(repository, ctx), repository, fresh ? 0 : FRESH, ctx),
				count: async (_args, ctx) => {
					const since = Date.now() - QUIET_AFTER;
					const counts = await Promise.all(
						(await all(COUNT_DAYS, COUNT_FRESH, ctx)).map(({ folder, repository }) =>
							// One repository GitHub won't answer for doesn't hide the others' count.
							boardOf(folder, repository, COUNT_FRESH, ctx).then(
								({ pulls, marks, ignored }) =>
									pulls.filter((pull) => {
										const mark = marks.find(({ number }) => number === pull.number);
										const stage = stageOf(pull, mark, ignored);
										return pull.updated >= since && (stage === "again" || stage === "ready");
									}).length,
								() => 0,
							),
						),
					);
					return counts.reduce((sum, count) => sum + count, 0);
				},
				detail: async ({ fresh, ...key }, ctx) => {
					const { hunks: _hunks, ...detail } = await wholeOf(key, fresh ? 0 : FRESH, ctx);
					return detail;
				},
				file: async ({ headSha, path, ...key }, ctx) => {
					// Any age: the page asks for the commit it shows.
					const { pull, hunks } = await wholeOf(key, Number.POSITIVE_INFINITY, ctx);
					if (pull.headSha !== headSha)
						throw refuse("moved-on", "The pull request has new commits. Refresh to see them.");
					return hunks.get(path) ?? [];
				},
				explanation: explanationNow,
				explain: async ({ fresh, ...key }, ctx) => {
					await startExplaining(key, fresh, ctx);
					return explanationNow(key, ctx);
				},
				review: reviewNow,
				setViewed: async ({ repository, number, ...mark }, ctx) => {
					const key = { repository, number };
					await (await ctx.get(PullsStore, {})).setViewed({ pull: keyOf(key), ...mark }, ctx);
					return reviewNow(key, ctx);
				},
				comment: async ({ repository, number, point, ...said }, ctx) => {
					const key = { repository, number };
					const comment = { ...said, id: randomUUID(), at: epochNow(), sentAt: null };
					if (!(await (await ctx.get(PullsStore, {})).add({ pull: keyOf(key), comment }, ctx)))
						throw refuse("too-many", `A pull request keeps ${COMMENTS_MAX} comments. Remove some first.`);
					if (point !== undefined)
						await (await ctx.get(PullsStore, {})).settle({ pull: keyOf(key), point, state: "asked" }, ctx);
					return reviewNow(key, ctx);
				},
				settle: async ({ point, fine, ...key }, ctx) => {
					const state = fine ? "fine" : null;
					await (await ctx.get(PullsStore, {})).settle({ pull: keyOf(key), point, state }, ctx);
					return reviewNow(key, ctx);
				},
				ignore: async ({ check, ignored, ...key }, ctx) => {
					const repository = key.repository.toLowerCase();
					await (await ctx.get(PullsStore, {})).ignore({ repository, check, ignored }, ctx);
					return reviewNow(key, ctx);
				},
				edit: async ({ id, body, ...key }, ctx) => {
					await (await ctx.get(PullsStore, {})).edit({ pull: keyOf(key), id, body }, ctx);
					return reviewNow(key, ctx);
				},
				remove: async ({ id, ...key }, ctx) => {
					await (await ctx.get(PullsStore, {})).remove({ pull: keyOf(key), id }, ctx);
					return reviewNow(key, ctx);
				},
				send: async (key, ctx) => {
					const pull = keyOf(key);
					// A second press waits for the first, and finds its drafts sent.
					const before = sending.get(pull) ?? Promise.resolve();
					const mine = before.catch(() => undefined).then(() => sendDrafts(key, ctx));
					sending.set(pull, mine);
					try {
						await mine;
					} finally {
						if (sending.get(pull) === mine) sending.delete(pull);
					}
					return reviewNow(key, ctx);
				},
				merge: async ({ headSha, ...key }, ctx) => {
					// Only a repository the owner works in, like everything else here.
					await folderOf(key.repository, ctx);
					try {
						await inWords(merge({ ...key, headSha }));
					} finally {
						// Merged or not, GitHub may say something else now.
						lists.clear();
						wholes.clear();
					}
					const { hunks: _hunks, ...detail } = await wholeOf(key, 0, ctx).catch((error: unknown) => {
						throw refuse("failed", `GitHub took the merge. How it stands now can't be read: ${said(error)}`);
					});
					return detail;
				},
			};
		},
		{ admit: admitOwner },
	);
}

export default defineFacet((host) => servePulls(host));
