// Model output boundaries: a verbose completion can never violate the summary or answer row schemas.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { type Ctx, type PiRoamPrincipal, PluginError, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ModelId, type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { authorize, fileProviders, type ProviderAccess, piConfigHome, resolveModel, textOf } from "../model.ts";

it("caps completion text at the destination field's limit", () => {
	const message = { content: [{ type: "text", text: "  abcdef  " }] };
	assert.equal(textOf(message, 4), "abcd");
	assert.equal(textOf(message, 20), "abcdef");
});

it("still rejects a completion with no text", () => {
	assert.throws(() => textOf({ content: [], errorMessage: "No answer." }, 20), /No answer\./);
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
			{} as Ctx<PiRoamPrincipal>,
		);
		assert.equal(resolved.definition.id, "chosen");
		assert.equal(resolved.definition.baseUrl, "https://api.example/v1");
		const authorized = await authorize(resolved, access, workspace, provider, {} as Ctx<PiRoamPrincipal>);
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
		const authorized = await authorize(resolved, access, workspace, provider, {} as Ctx<PiRoamPrincipal>);
		assert.equal(authorized.auth.apiKey, "contract-key");
	});
});

it("resolves another plugin's provider through SessionModels and its authorize contract", async () => {
	await withConfig(async () => {
		const definition = { id: "chosen", provider: "custom", api: "openai-completions" };
		const ctx = {
			get: async (Type: unknown) => {
				assert.equal(Type, SessionModels);
				return {
					definition: async () => definition,
					release: () => {},
				};
			},
		} as unknown as Ctx<PiRoamPrincipal>;
		let authorizeArgs: unknown;
		const access = accessFor("acme.models.provider", "custom", async (args) => {
			authorizeArgs = args;
			return { auth: { apiKey: "contract-key" } };
		});
		const resolved = await resolveModel(workspace, undefined, { provider, model, thinking: "medium" }, access, ctx);
		assert.equal(resolved.definition, definition);
		const authorized = await authorize(resolved, access, workspace, provider, ctx);
		assert.deepEqual(authorizeArgs, {});
		assert.equal(authorized.auth.apiKey, "contract-key");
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

function accessFor(
	kind: string,
	name: string,
	onAuthorize?: (args: unknown) => Promise<{ auth: { apiKey: string } }>,
): ProviderAccess {
	return {
		things: { answerOf: async () => ({ kind, name }) } as never,
		providers: (async () => ({ authorize: onAuthorize ?? (async () => ({ auth: {} })) })) as never,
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
