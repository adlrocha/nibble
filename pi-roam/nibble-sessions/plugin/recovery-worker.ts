// The one write path for native recovery: a fresh session's main Durable conversation, never the source JSONL.
import { isDeepStrictEqual } from "node:util";
import type { Context, FacetHost, PiRoamPrincipal, Static } from "@earendil-works/pi-roam/v1";
import { invalid, until } from "@earendil-works/pi-roam/v1";
import {
	admitBySessionAccess,
	type EntryDraft,
	type EntryId,
	type Message,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { type ImportedEntry, SessionImporter } from "./recovery-contract.ts";
import { importedEntriesError } from "./recovery-transcript.ts";

const BATCH = 50;

type ImportedEntries = Static<typeof ImportedEntry>[];

/**
 * Adds to a session the `entries` after those it has, `done`, some at a time. It stops where somebody wrote in the
 * session meanwhile: what is older can't go in after that.
 */
export async function addEntries(
	durable: Pick<OpenHarness["durable"], "commit">,
	entries: ImportedEntries,
	done: readonly { readonly id: EntryId }[],
	ctx: Context,
): Promise<{ readonly count: number; readonly warnings: string[]; readonly isWhole: boolean }> {
	const ids = new Map<string, EntryId>(done.map(({ id }, at) => [entries[at]!.sourceId, id]));
	const warnings: string[] = [];
	let last = done.at(-1)?.id;
	let count = 0;
	// pi-ai has no single wire schema for its provider-native Message union. The catalog's converter produces
	// these values; a direct session caller can affect only its own transcript and can read no host path.
	for (let start = done.length; start < entries.length; start += BATCH) {
		const batch = entries.slice(start, start + BATCH);
		const isIn = await durable.commit(async (tx) => {
			if ((await tx.latestEntryId(ROOT_CONVERSATION_ID)) !== last) return false;
			for (const imported of batch) {
				let head: EntryId | "self" | undefined;
				if (imported.kind === "pi.compaction") {
					head = "self";
					if (imported.firstKeptId !== undefined) {
						const kept = ids.get(imported.firstKeptId);
						if (kept === undefined)
							warnings.push(
								`Compaction kept-entry ${imported.firstKeptId} was not imported; starting a new context.`,
							);
						else head = kept;
					}
				}
				const edits = (imported.edits ?? []).flatMap((edit) => {
					const target = ids.get(edit.targetId);
					if (target === undefined) {
						warnings.push(`Skipped a context edit whose target ${edit.targetId} was not imported.`);
						return [];
					}
					return [
						edit.action === "omit"
							? { target, action: "omit" as const }
							: { target, action: "replace" as const, messages: [edit.message as Message] },
					];
				});
				const draft: EntryDraft = {
					kind: imported.kind,
					...(imported.model === undefined ? {} : { model: imported.model as Message[] }),
					...(imported.kind === "pi.tool-result" ? { data: { diagnostics: [] } } : {}),
					...(imported.kind === "pi.compaction" ? { data: { reason: "manual" }, head } : {}),
					...(edits.length === 0 ? {} : { edits }),
				};
				const appended = await tx.appendEntry(ROOT_CONVERSATION_ID, draft);
				ids.set(imported.sourceId, appended.id);
				last = appended.id;
				count += 1;
			}
			return true;
		}, ctx);
		if (!isIn) return { count, warnings, isWhole: false };
	}
	return { count, warnings, isWhole: true };
}

/** Serves structured native import. The server reads host files; no path or file read is available through this remote. */
export function serveSessionImporter(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionImporter,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			let writing = false;
			return {
				write: async ({ entries, resumes }, ctx: Context) => {
					if (writing) throw invalid("args", "nibble: this session is already being recovered");
					writing = true;
					try {
						const malformed = importedEntriesError(entries);
						if (malformed !== undefined) throw invalid("args", `nibble: ${malformed}`);
						const open = (await until(harness, (value) => value !== undefined, ctx))!;
						const conversation = await open.durable.conversation(ROOT_CONVERSATION_ID, ctx);
						if (conversation === undefined) throw invalid("args", "nibble: the session has no main conversation");
						const existing = await conversation.entries(
							{ order: "ascending" },
							entries.length + 1,
							undefined,
							ctx,
						);
						const isStart = existing.items.every(({ kind, model }, at) => {
							const same = entries[at];
							return kind === same?.kind && isDeepStrictEqual(model ?? [], same.model ?? []);
						});
						const done = existing.items.length;
						const wentOn = { entries: 0, warnings: ["The session went on before all of its history was in."] };
						if (!isStart && resumes === true) return wentOn;
						if (done > 0 && resumes !== true)
							throw invalid("args", "nibble: native recovery requires an empty Pi Roam session");
						const added = await addEntries(open.durable, entries, existing.items, ctx);
						if (added.isWhole) return { entries: added.count, warnings: added.warnings };
						if (resumes === true) return { ...wentOn, entries: added.count };
						throw invalid("args", "nibble: somebody wrote in the session while its history went in");
					} finally {
						writing = false;
					}
				},
			};
		},
		{ admit: admitBySessionAccess(SessionImporter) },
	);
}
