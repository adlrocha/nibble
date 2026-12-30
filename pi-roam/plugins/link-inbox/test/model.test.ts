// Model output boundaries: a verbose completion can never violate the summary or answer row schemas.

import assert from "node:assert/strict";
import { it } from "node:test";
import { textOf } from "../model.ts";

it("caps completion text at the destination field's limit", () => {
	const message = { content: [{ type: "text", text: "  abcdef  " }] };
	assert.equal(textOf(message, 4), "abcd");
	assert.equal(textOf(message, 20), "abcdef");
});

it("still rejects a completion with no text", () => {
	assert.throws(() => textOf({ content: [], errorMessage: "No answer." }, 20), /No answer\./);
});
