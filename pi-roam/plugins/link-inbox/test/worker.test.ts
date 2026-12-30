// Agent saves stay at Pi, where the inbox's list, detail and archive actions can hold the link.

import assert from "node:assert/strict";
import { it } from "node:test";
import { PI_WORKSPACE, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { inboxWorkspace } from "../worker.ts";

it("uses the Global inbox for default and explicit Pi saves", () => {
	assert.equal(inboxWorkspace(undefined), PI_WORKSPACE);
	assert.equal(inboxWorkspace(PI_WORKSPACE), PI_WORKSPACE);
});

it("refuses a workspace the inbox cannot open from", () => {
	assert.throws(() => inboxWorkspace("ws-team" as WorkspaceId), /Global inbox/);
});
