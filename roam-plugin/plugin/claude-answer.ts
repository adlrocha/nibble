// One assistant message of Claude's, streamed as Pi's own models stream theirs.
//
// The shape of this file, of the step tool and of the provider follows pi-roam-harnesses (MIT, Copyright (c) 2026
// Edgardo Yoliani; see LICENSE-pi-roam-harnesses).
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	isRetryableAssistantError,
	uuidv7,
} from "@earendil-works/pi-roam/v1/worker";
import { STEP_TOOL } from "./claude-contract.ts";
import { wordsOf } from "./claude-steps.ts";

/** A tool call of Claude's. */
export type ClaudeCall = { readonly id: string; readonly name: string; readonly input: unknown };

export class ClaudeAnswer {
	readonly stream = createAssistantMessageEventStream();
	readonly #message: AssistantMessage;

	constructor(model: { readonly id: string; readonly api: string; readonly provider: string }) {
		this.#message = {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: Date.now(),
		};
	}

	start(): void {
		this.stream.push({ type: "start", partial: this.#message });
	}

	/** A block of Claude's: its transcript has them whole. */
	said(type: "text" | "thinking", words: string): void {
		const partial = this.#message;
		const last = partial.content.at(-1);
		if (last?.type !== type) {
			this.#endBlock();
			partial.content.push(type === "text" ? { type, text: "" } : { type: "thinking", thinking: "" });
			this.stream.push({ type: `${type}_start`, contentIndex: partial.content.length - 1, partial });
		}
		const block = partial.content.at(-1);
		const delta = last?.type === type ? `\n\n${words}` : words;
		if (block?.type === "text") block.text += delta;
		else if (block?.type === "thinking") block.thinking += delta;
		this.stream.push({ type: `${type}_delta`, contentIndex: partial.content.length - 1, delta, partial });
	}

	used(tokens: number): void {
		this.#message.usage.totalTokens = tokens;
	}

	/** Ends with Claude's steps, whose results Pi then waits for. */
	steps(calls: readonly ClaudeCall[]): void {
		this.#endBlock();
		const partial = this.#message;
		for (const { id, name, input } of calls) {
			const args = { step: id, tool: name, ...wordsOf(name, input) };
			const toolCall = { type: "toolCall" as const, id: `step_${uuidv7()}`, name: STEP_TOOL, arguments: args };
			const contentIndex = partial.content.push(toolCall) - 1;
			this.stream.push({ type: "toolcall_start", contentIndex, partial });
			this.stream.push({ type: "toolcall_delta", contentIndex, delta: JSON.stringify(args), partial });
			this.stream.push({ type: "toolcall_end", contentIndex, toolCall, partial });
		}
		this.#end("toolUse");
	}

	done(): void {
		this.#endBlock();
		this.#end("stop");
	}

	/** `again`: Pi may ask once more by itself, which it never does otherwise: Claude may have changed files already. */
	failed(isStopped: boolean, why: string, again = false): void {
		const message = this.#message;
		message.stopReason = isStopped ? "aborted" : "error";
		message.errorMessage = why;
		if (!isStopped && !again && isRetryableAssistantError(message))
			message.errorMessage = "Claude Code stopped with an error. Look at what it did, then send again.";
		this.stream.push({ type: "error", reason: message.stopReason, error: message });
		this.stream.end();
	}

	#end(reason: "stop" | "toolUse"): void {
		this.#message.stopReason = reason;
		this.stream.push({ type: "done", reason, message: this.#message });
		this.stream.end();
	}

	#endBlock(): void {
		const partial = this.#message;
		const contentIndex = partial.content.length - 1;
		const block = partial.content[contentIndex];
		if (block?.type === "text") this.stream.push({ type: "text_end", contentIndex, content: block.text, partial });
		else if (block?.type === "thinking")
			this.stream.push({ type: "thinking_end", contentIndex, content: block.thinking, partial });
	}
}
