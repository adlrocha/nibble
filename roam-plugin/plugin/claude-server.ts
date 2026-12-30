// Claude Code on the server: its one model provider in Pi, and the look at its native sessions that keeps their chats.
//
// The provider must never become a new session's model by itself. While no default is set, Pi takes the first model of
// the provider it lists last, and lists equally near ones by their ids. So this one is kept under a key whose id sorts
// first, and it offers nothing until this Pi has a model of another provider, or its owner says to do without one.
import { setTimeout as delay } from "node:timers/promises";
import {
	allow,
	bool,
	constant,
	contribute,
	type defineFacet,
	deny,
	type FacetHost,
	invalid,
	method,
	obj,
	type PiRoamPrincipal,
	reportError,
	type Static,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelInfo,
	type ModelsRefreshedAt,
	PromptCache,
	SessionModels,
} from "@earendil-works/pi-roam/v1/providers";
import {
	admitOwner,
	makeThing,
	OneThing,
	serveRequestTypes,
	thingIdFor,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, ModelRows, modelRows, setPromptCache } from "@earendil-works/pi-roam/v1/server/providers";
import { openAsks } from "./claude-asks.ts";
import { ClaudeCli } from "./claude-cli.ts";
import {
	type CarriedSettings,
	CLAUDE_MODELS,
	CLAUDE_NAME,
	CLAUDE_TYPE,
	ClaudeAsks,
	ClaudeLinks,
	ClaudeNewChats,
	ClaudeProvider,
	ClaudeProviderId,
	ClaudeSettings,
	definitionOf,
	FIRST_SETTINGS,
	FirstClaudeSession,
	OldClaudeSession,
	SETTINGS_ENV,
} from "./claude-contract.ts";
import { ClaudeMirror, mirrorServices } from "./claude-mirror.ts";
import { ClaudeStore, FirstClaudeStore, serveClaudeStore } from "./claude-store.ts";
import { nibblePlugin } from "./plugin.ts";

const LOOK_MS = 3_000;
const BY = { kind: "plugin", plugin: nibblePlugin.name } as const;

const Kept = obj({ settings: ClaudeSettings, isOffered: bool() });
const isOffered = (kept: Static<typeof Kept>): boolean => kept.isOffered || kept.settings.alone;
const Settings = nibblePlugin.thingValue(ClaudeProvider, "claude-settings", {
	version: 1,
	schema: Kept,
	empty: { settings: FIRST_SETTINGS, isOffered: false },
});
/** Warming would start turns of its own on the person's plan. */
const Cache = nibblePlugin.thingValue(ClaudeProvider, "claude-prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: { ...DEFAULT_PROMPT_CACHE, warm: false },
});
/** The provider's row in Pi's lists of models, one object for all who read it. */
const Rows = nibblePlugin.local("claude-models", {
	version: 1,
	params: { thing: ClaudeProviderId },
	members: { rows: ModelRows, kept: Kept, set: method(ClaudeSettings), offer: method() },
});

/** How many keys are looked through: the least of their ids then sorts before nearly any other. */
const KEYS = 4_096;
/** The provider's key in the Pi whose id is `pi`: always the same one there. */
export function claudeKeyIn(pi: WorkspaceId): string {
	const ids = Array.from({ length: KEYS }, (_, at) => ({
		key: `claude-${at}`,
		id: String(thingIdFor(pi, ClaudeProvider, `claude-${at}`)),
	}));
	return ids.reduce((least, one) => (one.id < least.id ? one : least)).key;
}

export function serveClaude(
	host: FacetHost<PiRoamPrincipal>,
	facet: Parameters<Parameters<typeof defineFacet>[0]>[1],
): void {
	serveClaudeStore(host);
	serveRequestTypes(facet, [ClaudeAsks]);
	const mirror = new ClaudeMirror(new ClaudeCli());
	serveLinks(host, mirror);
	serveNewChats(host);
	serveProvider(host);
	// The old dashboards' entries go; the native sessions they stood for come back as chats.
	thingServer(host, FirstClaudeSession, { implement: () => ({}) });
	thingServer(host, OldClaudeSession, { implement: () => ({}) });
	facet.contribute(ModelDefinitions, [
		{ kind: ClaudeProvider.name, definition: async (_thing, model) => definitionOf(model) },
	]);
	contribute(host, nibblePlugin.id("claude"), (self) => {
		self.onLive(async (ctx) => {
			await openAsks();
			const services = await mirrorServices(ctx);
			const { things, store } = services;
			const pi = await things.pi({}, ctx);
			const made = { workspace: pi, name: CLAUDE_NAME, input: {}, by: BY, key: claudeKeyIn(pi) };
			const { thing } = await makeThing(things, ClaudeProvider, made, ctx);
			const rows = await ctx.get(Rows, { thing });
			for (const kept of [await ctx.get(FirstClaudeStore, {}), store])
				for (const old of (await kept.old.all.page({}, 10_000, ctx)).items) {
					await things.remove({ thing: old.thing }, ctx);
					await kept.forgetOld(old, ctx);
				}
			const models = await ctx.get(SessionModels, { workspace: pi, agents: "new" });
			for (;;) {
				try {
					if (!rows.kept.value.isOffered) {
						const others = (await models.list!({}, ctx)).filter(
							({ provider }) => String(provider) !== String(thing),
						);
						if (others.some((row) => row.models.length > 0)) await rows.offer(ctx);
					}
					if (isOffered(rows.kept.value))
						await mirror.look(services, thing, rows.kept.value.settings.mirrors, ctx);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) return;
					reportError("nibble: Claude Code's sessions could not be read", error, ctx);
				}
				await delay(LOOK_MS, undefined, { signal: ctx.abortSignal });
			}
		});
	});
}

/** What a chat's worker tells of the native sessions it works with; no one else reaches it. */
function serveLinks(host: FacetHost<PiRoamPrincipal>, mirror: ClaudeMirror): void {
	host.serve(
		ClaudeLinks,
		(_params, principal, _admitted, self) => {
			const store = self.get(ClaudeStore, {});
			const mine = (): WorkspaceId => {
				if (principal?.kind !== "worker") throw invalid("args", "claude: for the sessions' workers");
				// A session is a workspace: they share their id.
				return principal.session as string as WorkspaceId;
			};
			return {
				hold: async () => ({ typed: mirror.hold(mine()) }),
				mine: (_args, ctx) => store.of({ workspace: mine() }, ctx),
				keep: async (link, ctx) => {
					// Once Claude goes on in it, no older history can go in before that.
					await store.put({ ...link, workspace: mine(), isGone: false, isPending: false }, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("claude: for the sessions' workers")),
		},
	);
}

/** The owner's page gives each chat brought in its first read mark. */
function serveNewChats(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		ClaudeNewChats,
		(_params, _principal, _admitted, self) => {
			const store = self.get(ClaudeStore, {});
			return { chats: store.fresh, marked: (chat, ctx) => store.marked(chat, ctx) };
		},
		{ admit: admitOwner },
	);
}

function serveProvider(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Rows, ({ thing }, self) => {
		const kept = Settings.at(self, thing);
		return {
			kept: kept.value,
			rows: modelRows(
				self,
				self.derive([kept.value], ([now]): ModelInfo[] => (isOffered(now) ? [...CLAUDE_MODELS] : [])),
			),
			set: async (settings, ctx) => {
				await kept.update((now) => ({ ...now, settings }), ctx);
				return null;
			},
			offer: async (ctx) => {
				await kept.update((now) => ({ ...now, isOffered: true }), ctx);
				return null;
			},
		};
	});
	thingServer(host, ClaudeProvider, {
		policy: { restrict: {} },
		values: [Settings, Cache],
		implement: ({ thing, self }) => {
			const cache = Cache.at(self, thing);
			const rows = self.get(Rows, { thing });
			const device = self.get(OneThing, { kind: ThisDevice.name });
			return {
				settings: () => self.derive([rows.kept], ([{ settings }]) => settings),
				setSettings: (settings, ctx) => rows.set(settings, ctx),
				info: constant({
					providerType: CLAUDE_TYPE,
					providerName: CLAUDE_NAME,
					method: "oauth" as const,
					status: "signedIn" as const,
					catalog: { kind: "listed" as const },
				}),
				models: self.list("models", rows.rows).value,
				// Claude Code signs in by itself: nothing secret passes through Pi.
				authorize: async () => ({
					auth: { apiKey: "external-process" },
					env: {
						[SETTINGS_ENV]: JSON.stringify({
							...rows.kept.value.settings,
							device: device.thing.value ?? "",
						} satisfies CarriedSettings),
					},
					source: "Claude Code's own sign-in",
				}),
				signInAgain: async () => {
					throw invalid("args", "claude: run `claude` in a terminal and sign in there");
				},
				modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "never" }),
				// Claude Code's own aliases always name its newest models.
				refreshModels: async () => null,
				promptCache: cache.value,
				setPromptCache: (changed, ctx) => setPromptCache(cache, changed, ctx),
			};
		},
	});
}
