// The link-inbox plugin on a session's worker: the link kind's agent tools. Agents read a link's content, summaries
// and thread, save new links, summarize and ask follow-ups — the same methods the app calls, as the agents, with the
// tick the things layer grants them. Nothing is held: each tool opens the link for its call.

import {
	agentTool,
	defineFacet,
	int,
	obj,
	opt,
	PI_WORKSPACE,
	str,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { LinkId, LinkKind, LinkRow } from "./contract.ts";
import { nameOf } from "./name.ts";

export default defineFacet((_host, self) => {
	thingTools(self, LinkKind, {
		description:
			"Link inbox: saved links (posts, articles, PDFs) with their fetched content, summaries and a Q&A thread per link. The owner reads them in the Link inbox app.",
		tools: ({ here }) => [save(here), read(), summarize(), ask(), archive()],
	});
});

const LINK_FROM = `\`link\` from ${agentTool(Workspace.name, "things")} of kind \`${LinkKind.name}\` or a save's answer`;

function read() {
	return defineTool({
		name: "read",
		description:
			`Reads a saved link (${LINK_FROM}): its URL, note, fetched content, summaries (model and prompt version each) ` +
			"and Q&A thread. Answers the link's row.",
		parameters: obj({ link: LinkId }),
		structuredOutputSchema: LinkRow,
		replay: "safe",
		execute: async ({ link }, _api, context) =>
			answered(await chord(async (ctx) => (await getThingWith(LinkKind, link, "read", ctx)).link.value, context)),
	});
}

function save(here: SessionObjects["here"]) {
	return defineTool({
		name: "save",
		description:
			"Saves a link in the owner's Global inbox, with an optional note on why. " +
			"The content is fetched and a first summary written automatically. Answers `{ link }`. " +
			MAKER_NOTE,
		parameters: obj({
			workspace: opt(WorkspaceId),
			url: str({ min: 8, max: 4_000 }),
			note: opt(str({ max: 500 })),
		}),
		structuredOutputSchema: obj({ link: LinkId }),
		execute: async ({ workspace, url, note }, _api, context) =>
			answered({
				link: await chord(
					(ctx) =>
						makeAsAgents(
							here,
							inboxWorkspace(workspace),
							LinkKind,
							{ name: nameOf(url, note), input: { url, note } },
							ctx,
						),
					context,
				),
			}),
	});
}

/** Every save lands at Pi, where the inbox lists links and its detail/card actions hold them. */
export function inboxWorkspace(workspace: WorkspaceId | undefined): WorkspaceId {
	if (workspace !== undefined && workspace !== PI_WORKSPACE)
		throw new Error("Links are saved in the owner's Global inbox, not another workspace.");
	return PI_WORKSPACE;
}

function summarize() {
	return defineTool({
		name: "summarize",
		description:
			`Writes a new summary of a saved link (${LINK_FROM}) beside the earlier ones, so they can be compared. ` +
			"Uses the inbox settings' model, else the Session defaults', else the first one offered. Answers `{ summary }` (the new summary's id).",
		parameters: obj({ link: LinkId }),
		structuredOutputSchema: obj({ summary: str() }),
		execute: async ({ link }, _api, context) =>
			answered({
				summary: await chord(async (ctx) => {
					const held = await getThingWith(LinkKind, link, "write", ctx);
					return (await held.summarize({}, ctx)).summary;
				}, context),
			}),
	});
}

function ask() {
	return defineTool({
		name: "ask",
		description:
			`Asks a follow-up question on a saved link's thread (${LINK_FROM}); the answer is written on the thread ` +
			"with the content, summary and earlier turns in context. Answers `{ turn }` once the answer is in.",
		parameters: obj({ link: LinkId, question: str({ min: 1, max: 4_000 }) }),
		structuredOutputSchema: obj({ turn: str() }),
		execute: async ({ link, question }, _api, context) =>
			answered({
				turn: await chord(async (ctx) => {
					const held = await getThingWith(LinkKind, link, "write", ctx);
					return (await held.ask({ question }, ctx)).turn;
				}, context),
			}),
	});
}

function archive() {
	return defineTool({
		name: "archive",
		description:
			`Archives or unarchives a saved link (${LINK_FROM}); archived links leave the Open tab but stay in the inbox. ` +
			"Answers `{ archived }` (1 archived, 0 open).",
		parameters: obj({ link: LinkId, archived: int({ min: 0, max: 1 }) }),
		structuredOutputSchema: obj({ archived: int() }),
		execute: async ({ link, archived }, _api, context) =>
			answered({
				archived: await chord(async (ctx) => {
					const held = await getThingWith(LinkKind, link, "write", ctx);
					await held.setArchived({ archived }, ctx);
					return archived;
				}, context),
			}),
	});
}
