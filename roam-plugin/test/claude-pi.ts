// A test's own Pi with Claude Code's sessions as chats: a whole throwaway Pi with real session workers and a stand-in `claude`
// (`fake-claude.mjs`): nothing here touches the developer's own Claude sessions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	Request,
	type RequestId,
	RequestInbox,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { type ProviderId, SessionModels } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, OneThing, Things, thingIdFor } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type ClaudeAnswered, type ClaudeAsked, ClaudeProvider } from "../plugin/claude-contract.ts";
import { claudeKeyIn } from "../plugin/claude-server.ts";
import { ClaudeStore } from "../plugin/claude-store.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const FAKE = fileURLToPath(new URL("fake-claude.mjs", import.meta.url));
const VARIABLES = ["HOME", "NIBBLE_CLAUDE_BIN", "FAKE_CLAUDE", "XDG_RUNTIME_DIR", "CLAUDE_CONFIG_DIR"] as const;
const before = Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]]));

export let home: string;
export let folder: string;
export let t: TestServer;
export let owner: PagePerson;
export let pi: WorkspaceId;
let claude: ProviderId;

beforeEach(async () => {
	home = realpathSync(mkdtempSync(join(tmpdir(), "nibble-claude-")));
	folder = join(home, "work");
	for (const name of ["work", "fake", "run"]) mkdirSync(join(home, name), { mode: 0o700 });
	process.env.HOME = home;
	process.env.NIBBLE_CLAUDE_BIN = FAKE;
	process.env.FAKE_CLAUDE = join(home, "fake");
	process.env.XDG_RUNTIME_DIR = join(home, "run");
	delete process.env.CLAUDE_CONFIG_DIR;
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await asServer(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	claude = thingIdFor(pi, ClaudeProvider, claudeKeyIn(pi)) as string as ProviderId;
	await testModelProvider(t, { workspace: pi, by: owner, name: "Pi's own" }, context);
	await eventually("Claude's models", async () =>
		(await offered()).some((row) => row.provider === claude && row.models.length > 0),
	);
});

afterEach(async () => {
	await t.close(context);
	for (const { pid } of natives())
		if (pid !== undefined)
			try {
				process.kill(pid);
			} catch {}
	for (const name of VARIABLES) {
		const value = before[name];
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	rmSync(home, { recursive: true, force: true });
});

const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> => t.host.root(fn, context);
export const asOwner = async <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
	(await t.client(owner, context)).root(fn, context);

export async function eventually(what: string, done: () => Promise<boolean> | boolean, ms = 30_000): Promise<void> {
	const end = Date.now() + ms;
	while (!(await done())) {
		if (Date.now() > end) assert.fail(`timed out: ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const offered = () =>
	asServer(async (ctx) => {
		const models = await ctx.get(SessionModels, { workspace: pi, agents: "new" });
		await until(models.complete, (isComplete) => isComplete, ctx);
		return models.list!({}, ctx);
	});

export const native = (...args: string[]) =>
	execFileSync(FAKE, args, { cwd: folder, encoding: "utf8", env: process.env });
export const natives = (): { id: string; sessionId: string; cwd: string; pid?: number; state?: string }[] => {
	const path = join(home, "fake", "sessions");
	if (!existsSync(path)) return [];
	return readdirSync(path)
		.filter((name) => name.endsWith(".json"))
		.map((name) => JSON.parse(readFileSync(join(path, name), "utf8")));
};
export const calls = (): string[][] => {
	const path = join(home, "fake", "log");
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
};

export function chat(model = "default", at = folder): Promise<SessionId> {
	return asServer(async (ctx) => {
		const machine = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value as MachineId;
		const { workspace } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{
				workspace: pi,
				name: "Work",
				input: {
					model: { provider: claude, model: ids.model(model), thinking: "off" },
					location: { kind: "folder", location: { machine, folder: ids.folder(at) } },
				},
				by: { kind: "person", person: owner.person },
			},
			ctx,
		);
		return sessionOf(workspace);
	});
}

async function mainOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, ({ rows }) => rows.length > 0, within("the agent", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	const conversation = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation });
}

export const send = (session: SessionId, text: string) =>
	asOwner(async (ctx) =>
		withTicks(await mainOf(session, ctx), "send")!.submit(
			{ parts: [text], whenBusy: "steer", requestId: uuidv7() },
			ctx,
		),
	);
export const stop = (session: SessionId) =>
	asOwner(async (ctx) => withTicks(await mainOf(session, ctx), "stop")!.abort(ctx));

function textOf({ model }: EntryRecord): string {
	const message = model?.[0];
	if (message === undefined || message.role === "system") return "";
	const { content } = message;
	if (typeof content === "string") return content;
	return content
		.flatMap((part) => (part.type === "text" && !part.text.startsWith("<sender") ? [part.text] : []))
		.join("\n");
}
export const inputs = (view: ConversationView) =>
	view.entries.filter(({ kind }) => kind === "pi.user" || kind.endsWith("input")).map(textOf);
export const answers = (view: ConversationView) =>
	view.entries.filter(({ kind }) => kind === "pi.assistant").map(textOf);

export const viewOf = (session: SessionId, done: (view: ConversationView) => boolean, what: string) =>
	asOwner(async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		return (await until(
			read.view,
			(view) => view !== null && done(view as ConversationView),
			within(what, ctx),
		)) as ConversationView;
	});
/** What went wrong in a chat, so that a test says it instead of waiting for its end. */
export const errorsIn = (view: ConversationView) =>
	view.entries.flatMap(({ model }) => {
		const message = model?.[0];
		return message?.role === "assistant" && message.stopReason === "error" ? [message.errorMessage ?? "?"] : [];
	});
export async function said(session: SessionId, text: string): Promise<ConversationView> {
	const view = await viewOf(
		session,
		(now) => errorsIn(now).length > 0 || answers(now).some((one) => one.includes(text)),
		text,
	);
	assert.deepEqual(errorsIn(view), []);
	return view;
}

export const pending = () =>
	asOwner(async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 5 }, ctx)).rows);
export async function asked(): Promise<{ request: RequestId; input: ClaudeAsked }> {
	await eventually("Claude asks", async () => (await pending()).length > 0);
	const { request } = (await pending())[0]!;
	return asOwner(async (ctx) => ({
		request,
		input: (await (await ctx.get(Request, { request })).read!({}, ctx)).input as ClaudeAsked,
	}));
}
export const reply = (request: RequestId, answer: ClaudeAnswered) =>
	asOwner(async (ctx) => (await ctx.get(Request, { request })).answer!({ answer }, ctx));

/** An answer from somebody who may write in the chat, but isn't an owner or admin. */
export async function replyAsEditor(session: SessionId, request: RequestId, answer: ClaudeAnswered): Promise<void> {
	const editor = await person(t, { name: "Editor", in: [session] }, context);
	await (await t.client(editor, context)).root(
		async (ctx) => (await ctx.get(Request, { request })).answer!({ answer }, ctx),
		context,
	);
}

/** What the plugin keeps of Claude's sessions. */
export const store = <T>(use: (links: Awaited<ReturnType<typeof storeIn>>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
	asServer(async (ctx) => use(await storeIn(ctx), ctx));
const storeIn = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(ClaudeStore, {});

/** The chats at the top of Pi, by name. */
export const chats = () =>
	asOwner(async (ctx) => {
		const { children } = await ctx.get(Workspace, { workspace: pi });
		return (await until(children, () => true, ctx)).rows;
	});

export const transcript = (): string => {
	const path = join(home, ".claude", "projects", "fake");
	if (!existsSync(path)) return "";
	return readdirSync(path)
		.map((name) => readFileSync(join(path, name), "utf8"))
		.join("");
};

export async function restart(): Promise<void> {
	t = await t.restart(context);
}
