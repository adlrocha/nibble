// How a session of nibble's history reads in the list.
import assert from "node:assert/strict";
import { it } from "node:test";
import { dayOf, projectOf, titleOf } from "../plugin/recovery-words.ts";

const NOW = new Date(2026, 0, 1, 9);
const at = (day: number, month = 0, year = 2026) => new Date(year, month, day, 23, 59).toISOString();

it("tells days apart by the calendar, also over a new year", () => {
	const day = (value: string | null) => dayOf(value, (key) => key, NOW);
	assert.equal(day(at(1)), "today");
	assert.equal(day(at(31, 11, 2025)), "yesterday");
	assert.match(day(at(30, 11, 2025)), /2025/);
	assert.equal(day(null), "noDate");
	assert.equal(day("not a date"), "noDate");
});

it("names a session by its folder on this machine, and a missing title by none", () => {
	assert.equal(projectOf({ hostWorkspace: "/home/me/nibble/", workspace: "/workspace" }), "nibble");
	assert.equal(projectOf({ hostWorkspace: null, workspace: null }), "");
	assert.equal(titleOf({ title: " Untitled session " }), "");
	assert.equal(titleOf({ title: "Fix it" }), "Fix it");
});
