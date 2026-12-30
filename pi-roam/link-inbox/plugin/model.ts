// Running one model request for a saved link, on the server: the model comes from the inbox settings, else the Pi's
// Session defaults, else the first offered model. Its definition comes from the owner's models.json or pi-ai's
// catalog. Auth comes through the provider thing's `authorize` first; a configured model-bound provider falls
// back to that file because its definition revision is not public. The request runs through pi-ai's `streamSimple`.
// Credentials never reach a summary, a thread, an error
// text or a log.

import { execFile as execFileCallback } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
	type Api,
	BACKGROUND_CONTEXT,
	type Ctx,
	callerKeyOf,
	type Model,
	type NativeWatchable,
	type PiRoamPrincipal,
	PluginError,
	type Reference,
	ThingsList,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type ModelProvider, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { loadProvider, type Things, type thingAs } from "@earendil-works/pi-roam/v1/server";
import type { ModelDefinitionSource } from "@earendil-works/pi-roam/v1/server/providers";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { ANSWER_MAX, DEFAULT_PROMPT, type InboxSettings, type LinkRow, SUMMARY_MAX } from "./contract.ts";
import { linkInboxPlugin } from "./plugin.ts";

/** Holds a model provider through its interface, from an object factory (`thingAs`). */
export type Providers = ReturnType<typeof thingAs<typeof ModelProvider>>;

/** What an object factory gives the model runner: its interface holder and the Things/kinds to read a revision. */
export type ProviderAccess = {
	readonly providers: Providers;
	readonly things: Reference<typeof Things>;
	readonly definitions: Pick<NativeWatchable<ReadonlyMap<string, { readonly value: ModelDefinitionSource }>>, "value">;
};

/** The model a request should use, resolved: `requested` (a per-call override) or the inbox/session defaults. */
export type ResolvedModel = {
	readonly choice: ModelChoice;
	readonly definition: Model<Api>;
	/** The provider thing's name (a models.json entry's key for a provider kept from the file). */
	readonly providerName?: string;
};

/** A provider thing's kind and name, as the server sees them: no answer of the caller's is needed, so the
 * model resolution never depends on a workspace's presence check (`SessionModels`' "not present"). */
async function providerInfo(
	access: ProviderAccess,
	workspace: WorkspaceId,
	provider: ProviderId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly kind: string; readonly name?: string }> {
	const answer = await access.things.answerOf(
		{ workspace, thing: provider, callerKey: callerKeyOf({ kind: "server" } as never) },
		ctx,
	);
	if (answer === null) throw new Error("This model provider isn't installed here.");
	return { kind: answer.kind, name: answer.name };
}

/** Resolves the model to use: `requested`, else `settings.model`, else Session defaults, else the first offered. */
export async function resolveModel(
	workspace: WorkspaceId,
	settings: InboxSettings | undefined,
	requested: ModelChoice | null | undefined,
	access: ProviderAccess,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ResolvedModel> {
	const choice =
		requested ?? settings?.model ?? (await sessionDefault(workspace, ctx)) ?? (await firstOffered(workspace, ctx));
	if (choice === null || choice === undefined)
		throw new PluginError(
			linkInboxPlugin.id("no-model"),
			"No model is configured. Pick one in Link inbox → Settings, or set one in your Session defaults.",
		);
	const info = await providerInfo(access, workspace, choice.provider as ProviderId, ctx);
	const providerType =
		info.kind.startsWith("pi.providers.") && info.kind !== "pi.providers.compatible"
			? info.kind.slice("pi.providers.".length)
			: undefined;
	// The definition comes from the owner's own models.json (a compatible endpoint's model entry, with its
	// baseUrl and limits), else pi-ai's catalog of a built-in provider. No SessionModels, no presence check.
	const files = await fileProviders();
	const fileKey = info.name !== undefined && files[info.name] !== undefined ? info.name : providerType;
	const entry = fileKey === undefined ? undefined : files[fileKey];
	const fromFile = entry?.models?.find((each) => each.id === choice.model);
	let definition: Model<Api> | undefined;
	if (fromFile !== undefined && entry !== undefined) {
		definition = {
			...fromFile,
			provider: entry.api === undefined ? fileKey! : compatibleProvider(entry.api),
			api: fromFile.api ?? entry.api ?? "openai-completions",
			baseUrl: entry.baseUrl ?? "",
			name: fromFile.name ?? fromFile.id,
			input: fromFile.input ?? ["text"],
			cost: fromFile.cost ?? { input: 0, output: 0 },
			contextWindow: fromFile.contextWindow ?? 128_000,
			maxTokens: fromFile.maxTokens ?? 8_192,
			reasoning: fromFile.reasoning ?? false,
		} as Model<Api>;
	} else if (providerType !== undefined) {
		const pi = await loadProvider(providerType);
		definition = pi?.getModels().find((each) => each.id === choice.model) as Model<Api> | undefined;
	}
	// Another plugin's provider kind has no file/catalog mapping here: its server-side definition registry has it,
	// without a person/worker tick or a session list's presence and completeness timing.
	if (definition === undefined)
		definition = (await access.definitions.value
			.get(info.kind)
			?.value.definition(choice.provider as ProviderId, choice.model, ctx)) as Model<Api> | undefined;
	if (definition === undefined)
		throw new Error(`The provider doesn't offer the model ${choice.model} (pick another in Settings).`);
	return { choice, definition, providerName: fileKey ?? info.name };
}

/** The nearest Session defaults' model (null when they name none): the last not-hidden row of its things list. */
async function sessionDefault(workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<ModelChoice | null> {
	const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "" });
	try {
		const listed = await list.list.watch(ctx);
		const nearest = listed.value.rows.findLast((row) => !row.hidden);
		await listed.stop();
		if (nearest === undefined) return null;
		const defaults = await ctx.get(SessionDefaultsKind.contract, { workspace, thing: nearest.thing });
		try {
			return withTicks(defaults, "read")?.defaults.value.model ?? null;
		} finally {
			defaults.release();
		}
	} finally {
		list.release();
	}
}

/** The first model any offered provider lists, when the caller may list them (none otherwise). */
async function firstOffered(workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<ModelChoice | null> {
	try {
		const models = await ctx.get(SessionModels, { workspace, agents: "new" });
		try {
			await until(models.complete, (value) => value === true, ctx);
			const listed = (await models.list?.({}, ctx)) ?? [];
			const row = listed.findLast((each) => each.models.length > 0);
			const info = row?.models[0];
			return row === undefined || info === undefined
				? null
				: { provider: row.provider, model: info.model, thinking: "medium" };
		} finally {
			models.release();
		}
	} catch {
		return null; // No models listed here: the no-model error tells the owner to pick one.
	}
}

const execFile = promisify(execFileCallback);

/** A provider's entry in `models.json` (the owner's own model configuration, read from the config folder). */
type FileProvider = {
	readonly baseUrl?: string;
	readonly api?: string;
	readonly apiKey?: string;
	readonly headers?: Record<string, string>;
	readonly authHeader?: boolean;
	readonly models?: {
		readonly id: string;
		readonly name?: string;
		readonly api?: Model<Api>["api"];
		readonly input?: Model<Api>["input"];
		readonly contextWindow?: number;
		readonly maxTokens?: number;
		readonly reasoning?: boolean;
		readonly cost?: Model<Api>["cost"];
		readonly thinkingLevelMap?: Model<Api>["thinkingLevelMap"];
		readonly compat?: Record<string, unknown>;
	}[];
};

/** Pi Roam's config home: XDG on Linux, always ~/.config on macOS. */
export function piConfigHome(
	env: Readonly<Record<string, string | undefined>> = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	const home = env.HOME ?? "";
	return platform === "darwin" ? join(home, ".config") : (env.XDG_CONFIG_HOME ?? join(home, ".config"));
}

/** Every `models.json` of this machine's Pis (usually one), by provider entry key; a key that two of them have is refused. */
export async function fileProviders(): Promise<Readonly<Record<string, FileProvider>>> {
	const dir = join(piConfigHome(), "pi", "server");
	const out: Record<string, FileProvider> = {};
	let names: string[] = [];
	try {
		names = (await readdir(dir)).sort();
	} catch {
		return out;
	}
	for (const name of names) {
		let parsed: { providers?: Record<string, FileProvider> };
		try {
			parsed = JSON.parse(await readFile(join(dir, name, "models.json"), "utf8")) as typeof parsed;
		} catch {
			// A Pi without a models.json, or one being written: nothing from it.
			continue;
		}
		for (const [key, value] of Object.entries(parsed.providers ?? {})) {
			if (out[key] !== undefined) throw new Error(`More than one Pi configures the model provider ${key}.`);
			out[key] = value;
		}
	}
	return out;
}

/** Resolves a configured key: a literal, `$ENV_VAR`, or `!command` run once (never logged, never in an error). */
async function resolveKey(configured: string | undefined): Promise<string | undefined> {
	if (configured === undefined) return undefined;
	if (configured.startsWith("!")) {
		const command = configured.slice(1);
		try {
			const { stdout } = await execFile("/bin/sh", ["-c", command], {
				timeout: 10_000,
				maxBuffer: 64_000,
				encoding: "utf8",
			});
			return stdout.trim();
		} catch {
			throw new Error("The provider's key command failed (check models.json).");
		}
	}
	if (configured.startsWith("$")) return process.env[configured.slice(1)];
	return configured;
}

/** The request code a model on an OpenAI/Anthropic/Google-compatible endpoint goes through. */
function compatibleProvider(api: string | undefined): string {
	if (api === "anthropic-messages") return "anthropic";
	if (api === "google-generative-ai") return "google";
	return "openai";
}

/** One request's auth: the provider contract first, then its models.json entry only for model-bound auth. */
export async function authorize(
	resolved: ResolvedModel,
	access: ProviderAccess,
	workspace: import("@earendil-works/pi-roam/v1").WorkspaceId,
	providerThing: ProviderId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{
	readonly auth: { apiKey?: string; headers?: Record<string, string | null>; baseUrl?: string };
	readonly requestProvider?: string;
}> {
	const files = await fileProviders();
	const entry = resolved.providerName === undefined ? undefined : files[resolved.providerName];
	// A person has no agents-only authorize tick: the trusted server authorizes for their call, as for the automatic
	// pipeline. The key is used here only and never reaches the answer, an error or a log.
	const as = ctx.principal?.kind === "person" ? (BACKGROUND_CONTEXT as Ctx<PiRoamPrincipal>) : ctx;
	try {
		const provider = await access.providers({ workspace, thing: providerThing }, as);
		const authorized = await provider.authorize?.({}, as);
		if (authorized === undefined) throw new Error("This model provider didn't authorize the request.");
		return { auth: authorized.auth };
	} catch (error) {
		// A configured provider needs its definition revision, which the public contract does not expose. Only that
		// refusal falls back to the owner's models.json; a credential or transport failure is never masked.
		if (entry === undefined || !needsModelAuth(error)) throw error;
		const apiKey = await resolveKey(entry.apiKey);
		const headers: Record<string, string> = { ...entry.headers };
		if (entry.authHeader === true && apiKey !== undefined && apiKey !== "")
			headers.Authorization = `Bearer ${apiKey}`;
		return {
			auth: { apiKey, headers, baseUrl: entry.baseUrl },
			requestProvider: entry.api === undefined ? resolved.providerName : compatibleProvider(entry.api),
		};
	}
}

/** A provider's error text without the credentials of the request, which some repeat in it: it is kept on the row. */
export function withoutSecrets(
	text: string,
	auth: { readonly apiKey?: string; readonly headers?: Readonly<Record<string, string | null>> },
): string {
	const values = [auth.apiKey, ...Object.values(auth.headers ?? {})].flatMap((value) =>
		value ? [value, value.replace(/^\S+ /, "")] : [],
	);
	return values
		.filter((value) => value.length >= SECRET_MIN)
		.sort((one, other) => other.length - one.length)
		.reduce((clean, value) => clean.replaceAll(value, "[hidden]"), text);
}

/** A shorter header value is a setting (`true`, `v1`), not a credential. */
const SECRET_MIN = 8;

/** Whether the provider contract requires a model and definition revision that the public API cannot supply. */
function needsModelAuth(error: unknown): boolean {
	return error instanceof PluginError && error.code === "pi.providers.needs-model";
}

/** The text of a link for the model: its note, source and (for answers) summary. */
function linkContext(row: LinkRow): string {
	const parts = [`URL: ${row.url}`];
	if (row.note !== undefined) parts.push(`Why the owner saved it: ${row.note}`);
	if (row.fetch.title !== undefined) parts.push(`Title: ${row.fetch.title}`);
	if (row.fetch.author !== undefined) parts.push(`Author: ${row.fetch.author}`);
	parts.push("", "--- Content ---", row.source ?? "(no content fetched)");
	return parts.join("\n").slice(0, 180_000);
}

/** The text content of a finished assistant message, capped to the row field that will store it. */
export function textOf(
	message: {
		content: readonly { type: string; text?: string }[];
		stopReason?: string;
		errorMessage?: string;
	},
	maxCharacters: number,
): string {
	const text = message.content
		.filter((part) => part.type === "text" && part.text !== undefined)
		.map((part) => part.text ?? "")
		.join("\n")
		.trim();
	if (text.length === 0) throw new Error(message.errorMessage ?? "The model answered with no text.");
	return text.slice(0, maxCharacters);
}

/** One completion with `resolved`, authorized per request through the provider thing (as the caller). */
async function complete(
	resolved: ResolvedModel,
	messages: { role: "user" | "assistant"; content: string }[],
	systemPrompt: string,
	maxCharacters: number,
	access: ProviderAccess,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	const { choice, definition } = resolved;
	// A model provider thing opens at the place it's used (Pi: the owner's providers), held through the interface.
	const pi = await access.things.pi({}, ctx);
	const { auth, requestProvider } = await authorize(resolved, access, pi, choice.provider as ProviderId, ctx);
	const effective = definition;
	const model: Model<Api> = {
		...effective,
		baseUrl: auth.baseUrl ?? effective.baseUrl,
		headers: { ...effective.headers, ...stripNulls(auth.headers) },
	};
	// pi-ai's request code for this provider (its id is the definition's `provider`), one completion drained.
	const code = await loadProvider(requestProvider ?? effective.provider);
	if (code === undefined) throw new Error(`The model's provider (${effective.provider}) isn't available here.`);
	// pi-ai's `normalizeContext`: the prompt as a leading system message (its TranscriptContext brand is type-only).
	const transcript = {
		messages: [
			{ role: "system", content: systemPrompt, timestamp: 0 },
			...messages.map((each) => ({ ...each, timestamp: Date.now() })),
		],
	} as unknown as Parameters<typeof code.streamSimple>[1];
	try {
		const stream = code.streamSimple(model, transcript, {
			apiKey: auth.apiKey,
			reasoning: (choice.thinking ?? "medium") as never,
		});
		for await (const event of stream) {
			if (event.type === "done") return textOf(event.message as never, maxCharacters);
			if (event.type === "error") throw new Error(event.error.errorMessage ?? "The model request failed.");
		}
	} catch (error) {
		throw new Error(withoutSecrets(error instanceof Error ? error.message : String(error), auth));
	}
	throw new Error("The model request ended with no answer.");
}

function stripNulls(headers: Record<string, string | null> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) if (value !== null) out[name] = value;
	return out;
}

/** Summarizes `row` with `resolved`, under the settings' prompt (the default when empty). */
export async function summarize(
	row: LinkRow,
	settings: InboxSettings,
	resolved: ResolvedModel,
	access: ProviderAccess,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	const prompt = settings.prompt.trim().length === 0 ? DEFAULT_PROMPT : settings.prompt;
	return complete(
		resolved,
		[{ role: "user", content: linkContext(row) }],
		`You summarize links saved in a personal read-later inbox.\n\n${prompt}`,
		SUMMARY_MAX,
		access,
		ctx,
	);
}

/** Answers the next question of `row`'s thread: content, the preferred summary and earlier turns in context. */
export async function answer(
	row: LinkRow,
	question: string,
	resolved: ResolvedModel,
	access: ProviderAccess,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<string> {
	const preferred = row.summaries.find((summary) => summary.preferred === 1) ?? row.summaries[0];
	const system = [
		"You answer follow-up questions about one link saved in a personal read-later inbox.",
		"Answer from the link's content and its summary; say plainly when the content doesn't contain the answer.",
		"Use the content's language unless the owner asks otherwise. Be concise, concrete, and faithful to the source.",
		"",
		linkContext(row),
		preferred === undefined ? "" : `\n--- Summary ---\n${preferred.markdown}`,
	].join("\n");
	// Earlier turns go into the prompt as plain text, not as assistant messages: a provider maps assistant
	// messages with their usage metadata, which a stored Q&A turn doesn't carry. Every answered turn that fits
	// the budget is included (oldest dropped first); the thread keeps them all.
	const HISTORY_BUDGET = 60_000;
	const earlier: string[] = [];
	let used = 0;
	for (const turn of [...row.thread].reverse()) {
		if (turn.status !== "answered" || turn.answer === undefined) continue;
		const size = turn.question.length + turn.answer.length;
		if (used + size > HISTORY_BUDGET) break;
		used += size;
		earlier.unshift(`Q: ${turn.question}\nA: ${turn.answer}`);
	}
	const prompt =
		earlier.length === 0 ? system : `${system}\n\n--- Earlier questions on this link ---\n${earlier.join("\n\n")}`;
	return complete(resolved, [{ role: "user", content: question }], prompt, ANSWER_MAX, access, ctx);
}
