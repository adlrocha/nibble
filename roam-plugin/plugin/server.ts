// Native Claude Code on This device: owner-only lifecycle control, discovery and read-only transcript presentation.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { defineFacet, invalid, reportError, uuidv7 } from "@earendil-works/pi-roam/v1";
import { admitOwner, makeThing, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { persistClaudeMapping } from "./claude-adoption.ts";
import { ClaudeCli } from "./claude-cli.ts";
import { ClaudeController, type ClaudeRecord, ClaudeSessionKind } from "./claude-contract.ts";
import { ClaudeManager } from "./claude-manager.ts";
import { ClaudeStore, serveClaudeStore } from "./claude-store.ts";
import { attachUrl, serveClaudeTerminal } from "./claude-terminal.ts";
import { readTranscript, transcriptPage } from "./claude-transcript.ts";
import { nibblePlugin } from "./plugin.ts";

const BY = { kind: "plugin", plugin: nibblePlugin.name } as const;
const POLL_MS = 3000;

export default defineFacet((host) => {
	serveClaudeStore(host);
	host.serve(
		ClaudeController,
		(_params, _principal, _admitted, self) => {
			const records = self.writable<ClaudeRecord[]>([]);
			const manager = new ClaudeManager(
				new ClaudeCli(),
				{
					prepare: async (sessionId, name, ctx) => {
						const store = await ctx.get(ClaudeStore, {});
						const existing = await store.find({ sessionId }, ctx);
						if (existing !== null) return existing.thing;
						const things = await ctx.get(Things, {});
						const workspace = await things.pi({}, ctx);
						return persistClaudeMapping({
							make: async () =>
								(
									await makeThing(
										things,
										ClaudeSessionKind,
										{ workspace, name, input: { sessionId }, by: BY, fixed: true },
										ctx,
									)
								).thing,
							put: async (thing) => {
								await store.put({ thing, sessionId }, ctx);
							},
							remove: async (thing) => {
								await things.remove({ thing }, ctx);
							},
						});
					},
					prune: async (present, ctx) => {
						const store = await ctx.get(ClaudeStore, {});
						const stale = (await store.list({}, ctx)).filter(({ sessionId }) => !present.has(sessionId));
						if (stale.length === 0) return;
						const things = await ctx.get(Things, {});
						for (const { thing } of stale) {
							await things.remove({ thing }, ctx);
							await store.remove({ thing }, ctx);
						}
					},
					abandon: async (thing, ctx) => {
						const things = await ctx.get(Things, {});
						await things.remove({ thing }, ctx);
						const store = await ctx.get(ClaudeStore, {});
						await store.remove({ thing }, ctx);
					},
				},
				(value) => records.set([...value.values()]),
			);
			self.onLive(async (ctx) => {
				for (;;) {
					try {
						await manager.poll(ctx);
					} catch (error) {
						if (ctx.abortSignal?.aborted) return;
						reportError("nibble: Claude Code discovery failed", error, ctx);
					}
					await delay(POLL_MS, undefined, { signal: ctx.abortSignal });
				}
			});
			return {
				records: self.derive([records], ([rows]) => rows),
				start: async ({ folder, prompt, name }, ctx) => {
					if (!isAbsolute(folder)) throw invalid("args", "claude: the project folder must be absolute");
					if (!(await stat(folder)).isDirectory())
						throw invalid("args", "claude: the project path is not a directory");
					return manager.start(
						{
							sessionId: uuidv7(),
							cwd: folder,
							prompt,
							...(name?.trim() ? { name: name.trim() } : {}),
						},
						ctx,
					);
				},
				resume: async ({ sessionId, prompt }, ctx) => {
					await manager.resume(sessionId, prompt, ctx);
					return null;
				},
				stop: async ({ sessionId }, ctx) => {
					await manager.stop(sessionId, ctx);
					return null;
				},
			};
		},
		{ admit: admitOwner },
	);

	thingServer(host, ClaudeSessionKind, {
		implement: ({ thing, self }) => {
			const store = self.get(ClaudeStore, {});
			const controller = self.get(ClaudeController, {});
			const stored = self.liveQuery(store.sessions.ofThing, { thing }, { first: 1 });
			const sessionId = () => {
				const id = stored.value.rows[0]?.sessionId;
				if (id === undefined) throw invalid("args", `claude: ${thing} has no native session mapping`);
				return id;
			};
			return {
				record: () =>
					self.derive([stored, controller.records], ([mapping, records]) => {
						const id = mapping.rows[0]?.sessionId;
						const record = records.find((candidate) => candidate.sessionId === id);
						if (record !== undefined) return record;
						return {
							id: "",
							sessionId: id ?? "",
							cwd: "",
							name: "Claude Code",
							state: "unknown",
							startedAt: 0,
							revision: 0,
						};
					}),
				transcript: async ({ beforeId }) => transcriptPage(await readTranscript(sessionId()), beforeId),
				resume: ({ prompt }, ctx) => controller.resume({ sessionId: sessionId(), prompt }, ctx),
				stop: (ctx) => controller.stop({ sessionId: sessionId() }, ctx),
				attach: async (_args, ctx) => ({ url: await attachUrl(thing, ctx) }),
			};
		},
		deleted: async (thing, ctx) => {
			const store = await ctx.get(ClaudeStore, {});
			await store.remove({ thing }, ctx);
		},
	});
	serveClaudeTerminal(host);
});
