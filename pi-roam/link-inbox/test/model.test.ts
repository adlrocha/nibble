// Model output boundaries: a verbose completion can never violate the summary or answer row schemas.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PiRoamPrincipal,
	PluginError,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { DEFAULT_PROMPT } from "../plugin/contract.ts";
import {
	authorize,
	fileProviders,
	type ProviderAccess,
	piConfigHome,
	resolveModel,
	textOf,
	withoutSecrets,
} from "../plugin/model.ts";

it("keeps the source-language summary rule neutral and applies it to the whole response", () => {
	assert.match(DEFAULT_PROMPT, /entire summary, including headings and labels, in the content's primary language/);
	assert.doesNotMatch(DEFAULT_PROMPT, /Spanish content: summarize in Spanish/);
});

it("caps completion text at the destination field's limit", () => {
	const message = { content: [{ type: "text", text: "  abcdef  " }] };
	assert.equal(textOf(message, 4), "abcd");
	assert.equal(textOf(message, 20), "abcdef");
});

it("still rejects a completion with no text", () => {
	assert.throws(() => textOf({ content: [], errorMessage: "No answer." }, 20), /No answer\./);
});

it("keeps credentials a provider repeats out of the error text", () => {
	const auth = {
		apiKey: "sk-test-123456",
		headers: { Authorization: "Bearer token-abcdef", "x-version": "v1", gone: null },
	};
	assert.equal(
		withoutSecrets("Wrong key sk-test-123456 (Bearer token-abcdef, token-abcdef) for v1", auth),
		"Wrong key [hidden] ([hidden], [hidden]) for v1",
	);
	assert.equal(withoutSecrets("No credit left.", {}), "No credit left.");
});

it("honors XDG on Linux and ~/.config on macOS", () => {
	const env = { HOME: "/home/test", XDG_CONFIG_HOME: "/xdg" };
	assert.equal(piConfigHome(env, "linux"), "/xdg");
	assert.equal(piConfigHome(env, "darwin"), "/home/test/.config");
});

it("resolves a file-backed model and uses its configured auth", async () => {
	await withConfig(async (config) => {
		await writeModels(config, "default", {
			openai: {
				apiKey: "file-key",
				baseUrl: "https://api.example/v1",
				models: [{ id: "chosen", name: "Chosen" }],
			},
		});
		const access = accessFor("pi.providers.openai", "openai", async () => {
			throw new PluginError("pi.providers.needs-model", "Model-bound auth.");
		});
		const resolved = await resolveModel(
			workspace,
			undefined,
			{ provider, model, thinking: "medium" },
			access,
			serverCtx,
		);
		assert.equal(resolved.definition.id, "chosen");
		assert.equal(resolved.definition.baseUrl, "https://api.example/v1");
		const authorized = await authorize(resolved, access, workspace, provider, serverCtx);
		assert.equal(authorized.auth.apiKey, "file-key");
		assert.equal(authorized.auth.baseUrl, "https://api.example/v1");
	});
});

it("uses provider-contract auth before a file credential when the contract allows it", async () => {
	await withConfig(async (config) => {
		await writeModels(config, "default", { openai: { apiKey: "file-key" } });
		const access = accessFor("pi.providers.openai", "openai", async () => ({ auth: { apiKey: "contract-key" } }));
		const resolved = {
			choice: { provider, model, thinking: "medium" as const },
			definition: { id: model } as never,
			providerName: "openai",
		};
		const authorized = await authorize(resolved, access, workspace, provider, serverCtx);
		assert.equal(authorized.auth.apiKey, "contract-key");
	});
});

it("resolves another plugin's provider through the definition registry and its authorize contract", async () => {
	await withConfig(async () => {
		const definition = { id: "chosen", provider: "custom", api: "openai-completions" };
		let authorizeArgs: unknown;
		const access = accessFor(
			"acme.models.provider",
			"custom",
			async (args) => {
				authorizeArgs = args;
				return { auth: { apiKey: "contract-key" } };
			},
			definition,
		);
		const resolved = await resolveModel(
			workspace,
			undefined,
			{ provider, model, thinking: "medium" },
			access,
			serverCtx,
		);
		assert.equal(resolved.definition, definition);
		const authorized = await authorize(resolved, access, workspace, provider, serverCtx);
		assert.deepEqual(authorizeArgs, {});
		assert.equal(authorized.auth.apiKey, "contract-key");
	});
});

it("uses configured file auth for a person who has no provider authorize tick", async () => {
	await withConfig(async (config) => {
		await writeModels(config, "default", { openai: { apiKey: "file-key" } });
		const access = accessFor("pi.providers.openai", "openai", async () => {
			throw new PluginError("pi.providers.needs-model", "Model-bound auth.");
		});
		const resolved = {
			choice: { provider, model, thinking: "medium" as const },
			definition: { id: model } as never,
			providerName: "openai",
		};
		const personCtx = { principal: { kind: "person" } } as Ctx<PiRoamPrincipal>;
		const authorized = await authorize(resolved, access, workspace, provider, personCtx);
		assert.equal(authorized.auth.apiKey, "file-key");
	});
});

it("authorizes a person's unconfigured provider through the server background", async () => {
	await withConfig(async () => {
		let authorizedAs: unknown;
		const access = accessFor("acme.models.provider", "custom", async (_args, callCtx) => {
			authorizedAs = callCtx;
			return { auth: { apiKey: "contract-key" } };
		});
		const resolved = {
			choice: { provider, model, thinking: "medium" as const },
			definition: { id: model } as never,
			providerName: "custom",
		};
		const personCtx = { principal: { kind: "person" } } as Ctx<PiRoamPrincipal>;
		const authorized = await authorize(resolved, access, workspace, provider, personCtx);
		assert.equal(authorized.auth.apiKey, "contract-key");
		assert.equal(authorizedAs, BACKGROUND_CONTEXT);
	});
});

it("refuses duplicate provider keys instead of merging them nondeterministically", async () => {
	await withConfig(async (config) => {
		await writeModels(config, "a", { openai: { apiKey: "a" } });
		await writeModels(config, "b", { openai: { apiKey: "b" } });
		await assert.rejects(fileProviders(), /More than one Pi configures the model provider openai/);
	});
});

const workspace = "ws-test" as WorkspaceId;
const provider = "provider-1" as ProviderId;
const model = "chosen" as ModelId;
const serverCtx = { principal: { kind: "server" } } as Ctx<PiRoamPrincipal>;

function accessFor(
	kind: string,
	name: string,
	onAuthorize?: (args: unknown, callCtx: unknown) => Promise<{ auth: { apiKey: string } }>,
	definition?: unknown,
): ProviderAccess {
	return {
		things: { answerOf: async () => ({ kind, name }) } as never,
		providers: (async (_at: unknown, callCtx: unknown) => ({
			authorize: async (args: unknown) => (onAuthorize === undefined ? { auth: {} } : onAuthorize(args, callCtx)),
		})) as never,
		definitions: { value: new Map([[kind, { value: { kind, definition: async () => definition } as never }]]) },
	};
}

async function writeModels(config: string, server: string, providers: object): Promise<void> {
	const dir = join(config, "pi", "server", server);
	await mkdir(dir, { recursive: true });
	await writeFile(join(dir, "models.json"), JSON.stringify({ providers }), "utf8");
}

async function withConfig(run: (config: string) => Promise<void>): Promise<void> {
	const config = await mkdtemp(join(tmpdir(), "link-inbox-models-"));
	const previous = process.env.XDG_CONFIG_HOME;
	process.env.XDG_CONFIG_HOME = config;
	try {
		await run(config);
	} finally {
		if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = previous;
		await rm(config, { recursive: true, force: true });
	}
}
