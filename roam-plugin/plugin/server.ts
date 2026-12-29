// Native Claude Code on This device: one host-lifetime directory shared by every owner, with owner-only remotes as
// façades for start/resume/stop. The CLI owns runtime state; JSONL is read-only presentation.
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	defineFacet,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	reportError,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, makeThing, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { persistClaudeMapping } from "./claude-adoption.ts";
import { ClaudeCli } from "./claude-cli.ts";
import { ClaudeController, ClaudeDirectory, type ClaudeRecord, ClaudeSessionKind } from "./claude-contract.ts";
import { ClaudeManager } from "./claude-manager.ts";
import { ClaudeStore, serveClaudeStore } from "./claude-store.ts";
import { attachUrl, serveClaudeTerminal } from "./claude-terminal.ts";
import { readTranscript, transcriptPage } from "./claude-transcript.ts";
import { nibblePlugin } from "./plugin.ts";

const BY = { kind: "plugin", plugin: nibblePlugin.name } as const;
const POLL_MS = 3000;

export default defineFacet((host) => {
	serveClaudeStore(host);
	serveDirectory(host);
	serveOwnerController(host);
	serveKind(host);
	serveClaudeTerminal(host);
});

/** The single reconciler and lifecycle queue for this host, regardless of how many owners hold the remote facade. */
function serveDirectory(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ClaudeDirectory, (_params, self) => {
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
				abandon: async (thing, ctx) => {
					const things = await ctx.get(Things, {});
					await things.remove({ thing }, ctx);
					const store = await ctx.get(ClaudeStore, {});
					await store.remove({ thing }, ctx);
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
					{ sessionId: uuidv7(), cwd: folder, prompt, ...(name?.trim() ? { name: name.trim() } : {}) },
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
	});
}

function serveOwnerController(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		ClaudeController,
		(_params, _principal, _admitted, self) => {
			const directory = self.get(ClaudeDirectory, {});
			return {
				records: directory.records,
				start: (args, ctx) => directory.start(args, ctx),
				resume: (args, ctx) => directory.resume(args, ctx),
				stop: (args, ctx) => directory.stop(args, ctx),
			};
		},
		{ admit: admitOwner },
	);
}

function serveKind(host: FacetHost<PiRoamPrincipal>): void {
	thingServer(host, ClaudeSessionKind, {
		implement: ({ thing, self }) => {
			const store = self.get(ClaudeStore, {});
			const directory = self.get(ClaudeDirectory, {});
			const stored = self.liveQuery(store.sessions.ofThing, { thing }, { first: 1 });
			const sessionId = () => {
				const id = stored.value.rows[0]?.sessionId;
				if (id === undefined) throw invalid("args", `claude: ${thing} has no native session mapping`);
				return id;
			};
			return {
				record: () =>
					self.derive([stored, directory.records], ([mapping, records]) => {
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
				resume: ({ prompt }, ctx) => directory.resume({ sessionId: sessionId(), prompt }, ctx),
				stop: (ctx) => directory.stop({ sessionId: sessionId() }, ctx),
				attach: async (_args, ctx) => ({ url: await attachUrl(thing, ctx) }),
			};
		},
		deleted: async (thing, ctx) => {
			const store = await ctx.get(ClaudeStore, {});
			await store.remove({ thing }, ctx);
		},
	});
}
