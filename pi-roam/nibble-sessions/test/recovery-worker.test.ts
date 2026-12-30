// A session's history goes in some entries at a time, while its chat can already be written in.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import type { EntryDraft, EntryId } from "@earendil-works/pi-roam/v1/worker";
import { addEntries } from "../plugin/recovery-worker.ts";

const old = (length: number) =>
	Array.from({ length }, (_, at) => ({
		sourceId: String(at),
		kind: "pi.user" as const,
		model: [{ role: "user" as const, content: `old ${at}`, timestamp: at + 1 }],
	}));

/** A session's entries, with something written by a person after `writtenAfter` commits. */
function session(writtenAfter: number) {
	const kinds: string[] = [];
	const idAt = (at: number) => (at < 0 ? undefined : ((at + 1) as EntryId));
	let commits = 0;
	const tx = {
		latestEntryId: async () => idAt(kinds.length - 1),
		appendEntry: async (_conversation: unknown, { kind }: EntryDraft) => {
			kinds.push(kind);
			return { id: idAt(kinds.length - 1) };
		},
	};
	const commit = async (change: (one: typeof tx) => unknown) => {
		if (commits++ === writtenAfter) kinds.push("pi.harness.input");
		return change(tx);
	};
	// Cast: the two calls an import makes in a commit are all it has.
	return { kinds, durable: { commit } as unknown as Parameters<typeof addEntries>[0] };
}

it("adds a whole history", async () => {
	const { kinds, durable } = session(Number.POSITIVE_INFINITY);
	const added = await addEntries(durable, old(120), [], BACKGROUND_CONTEXT);
	assert.deepEqual([added.count, added.isWhole, kinds.length], [120, true, 120]);
});

it("adds nothing older after what a person wrote between two batches", async () => {
	const { kinds, durable } = session(1);
	const added = await addEntries(durable, old(120), [], BACKGROUND_CONTEXT);
	assert.equal(added.isWhole, false);
	assert.ok(added.count > 0 && added.count < 120);
	assert.equal(kinds.at(-1), "pi.harness.input");
	assert.equal(kinds.length, added.count + 1);
});
