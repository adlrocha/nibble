// A conversation's native Claude session while Pi follows it: what its transcript says next, the results its steps wait
// for, and what is still to be typed into it.

import type { ClaudeCall } from "./claude-answer.ts";
import type { ClaudeAsk } from "./claude-asks.ts";
import { asksOf } from "./claude-asks.ts";
import type { ClaudeChoice, ClaudeCli, NativeSession } from "./claude-cli.ts";
import { type ClaudeEvent, ClaudeLog, type LoggedEvent } from "./claude-log.ts";
import { isSame } from "./claude-prompt.ts";

export type StepResult = { readonly text: string; readonly isError: boolean };

/** How often Claude's own list is read at most. */
const ROSTER_MS = 1_000;

export class ClaudeTurn {
	readonly sessionId: string;
	readonly cli: ClaudeCli;
	readonly results = new Map<string, StepResult>();
	/** The steps Pi was told of whose result it hasn't got yet. */
	readonly open = new Map<string, ClaudeCall>();
	/** What was sent and hasn't shown up in the transcript yet. */
	awaited: string[] = [];
	/** What waits to be typed: a dialog is open. */
	outbox: string[] = [];
	/** Whether a turn is followed. */
	isRunning = false;
	/** When something last happened. */
	movedAt = Date.now();
	/** Up to where the transcript is in the chat. */
	through: number;
	readonly #log: ClaudeLog;
	readonly #claimed = new Set<string>();
	#queue: LoggedEvent[] = [];
	#session: NativeSession | undefined;
	#lookedAt = 0;

	constructor(cli: ClaudeCli, sessionId: string, through: number) {
		this.cli = cli;
		this.sessionId = sessionId;
		this.through = through;
		this.#log = new ClaudeLog(sessionId, through);
	}

	/** Takes in what Claude wrote since. */
	async pump(): Promise<void> {
		const events = await this.#log.read();
		if (events.length > 0) this.movedAt = Date.now();
		for (const one of events) {
			if (one.event.kind === "result")
				this.results.set(one.event.tool, { text: one.event.text, isError: one.event.isError });
			else this.#queue.push(one);
		}
	}

	peek(): ClaudeEvent | undefined {
		return this.#queue[0]?.event;
	}

	next(): ClaudeEvent | undefined {
		const first = this.#queue.shift();
		if (first !== undefined) this.through = first.to;
		return first?.event;
	}

	/** Whether the transcript has `text` as a message that isn't in the chat yet: it was typed in the terminal. */
	hasUnread(text: string): boolean {
		return this.#queue.some(({ event }) => event.kind === "prompt" && isSame(event.text, text));
	}

	/** Leaves out all before the last message `text`: Claude went on in a copy, whose transcript starts with the old one. */
	skipTo(text: string): boolean {
		const at = this.#queue.findLastIndex(({ event }) => event.kind === "prompt" && isSame(event.text, text));
		if (at < 0) return false;
		this.#queue = this.#queue.slice(at);
		return true;
	}

	/** The session's row in Claude's list, a second old at most; `undefined`: it isn't there. */
	async session(isFresh = false): Promise<NativeSession | undefined> {
		if (isFresh || Date.now() - this.#lookedAt > ROSTER_MS) {
			this.#session = (await this.cli.list()).find(({ sessionId }) => sessionId === this.sessionId);
			this.#lookedAt = Date.now();
		}
		return this.#session;
	}

	/** Types what waits, unless a dialog is open. */
	async flush(): Promise<void> {
		const [first] = this.outbox;
		if (first === undefined) return;
		const session = await this.session(true);
		if (session?.pid === undefined)
			throw new Error("The Claude Code session ended before it took your message. Send it again.");
		if (session.isAsking) return;
		if (await this.cli.say(session, first)) {
			this.outbox.shift();
			this.movedAt = Date.now();
		}
	}

	/** Goes on in the session with `text`, by whatever way it can take it; the id it goes on under. */
	async send(
		text: string,
		choice: ClaudeChoice,
		isOtherChoice: boolean,
		folder: () => Promise<string>,
	): Promise<string> {
		this.awaited.push(text);
		const session = await this.session(true);
		if (session?.pid !== undefined && isOtherChoice && session.id !== undefined && !session.isWorking) {
			// Another model or effort is taken at a start only.
			await this.cli.stop(session.id);
			for (let tries = 0; (await this.session(true))?.pid !== undefined && tries < 50; tries++) await sleep(100);
		} else if (session?.pid !== undefined) {
			this.outbox.push(text);
			await this.flush();
			return this.sessionId;
		}
		// One Claude has taken off its list still has its transcript.
		const cwd = session?.cwd ?? (await folder());
		return sessionIdOf(this.cli, await this.cli.resume(this.sessionId, cwd, text, choice));
	}

	/** Claude's own Stop, where it still works. */
	async interrupt(): Promise<void> {
		if (!this.isRunning) return;
		this.isRunning = false;
		this.awaited = [];
		this.outbox = [];
		this.open.clear();
		const session = await this.session(true);
		if (session?.pid !== undefined && session.isWorking) await this.cli.interrupt(session);
	}

	/** An ask no other step has taken: that of `call`, or one of a subagent's or of a step Pi doesn't show yet. */
	async claim(call: { readonly name: string; readonly input: unknown }): Promise<ClaudeAsk | undefined> {
		const free = (await asksOf(this.sessionId)).filter(({ id }) => !this.#claimed.has(id));
		const own = free.find(({ tool }) => tool === call.name);
		// Another open step's ask is that step's to show.
		const ask = own ?? free.find(({ tool }) => ![...this.open.values()].some(({ name }) => name === tool));
		if (ask !== undefined) this.#claimed.add(ask.id);
		return ask;
	}

	/** Leaves `ask` for another step. */
	release(ask: ClaudeAsk): void {
		this.#claimed.delete(ask.id);
	}
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The whole id of the background session `id`. */
export async function sessionIdOf(cli: ClaudeCli, id: string): Promise<string> {
	for (let tries = 0; tries < 60; tries++) {
		const found = (await cli.list()).find((one) => one.id === id);
		if (found !== undefined) return found.sessionId;
		await sleep(250);
	}
	throw new Error(`Claude Code started session ${id} but doesn't list it.`);
}
