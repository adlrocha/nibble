// What owners' Pis have stored: Pi refuses to open a table whose recorded definition was edited in place, and every
// other test starts from an empty store, where that never shows.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { FetchState, InboxSettings, Summary, Turn } from "../plugin/contract.ts";

it("keeps the stored columns' definitions as owners' tables recorded them", () => {
	const hashOf = (schema: object) => createHash("sha256").update(JSON.stringify(schema)).digest("hex").slice(0, 16);
	assert.deepEqual(
		{ fetch: hashOf(FetchState), summary: hashOf(Summary), turn: hashOf(Turn), settings: hashOf(InboxSettings) },
		{
			fetch: "01c887595449c54f",
			summary: "17fe422cdddc384a",
			turn: "62f0979ab6d7035e",
			settings: "9b2ff4703ddf99e7",
		},
		"a changed column needs a new version of it with a migration, not an edit",
	);
});
