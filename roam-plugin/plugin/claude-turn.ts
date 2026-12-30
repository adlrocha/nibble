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
	readonly #open = new Map<string, ClaudeCall>();
	/** What was sent and hasn't shown up in the transcript yet. */
	#awaited: string[] = [];
	/** What waits to be typed: a dialog is open. */
	#outbox: string[] = [];
	#isRunning = false;
	/** When something last happened. */
	movedAt = Date.now();
	/** Up to where the transcript is in the chat. */
	through: number;
	readonly #log: ClaudeLog;
	readonly #claimed = new Set<string>();
	#queue: LoggedEvent[] = [];
	#session: NativeSession | undefined;
	#lookedAt = 0;
	/** What was written into Claude's input and not sent. */
	#draft = "";
	#typing: Promise<void> = Promise.resolve();

	constructor(cli: ClaudeCli, sessionId: string, through: number) {
		this.cli = cli;
		this.sessionId = sessionId;
		this.through = through;
		this.#log = new ClaudeLog(sessionId, through);
	}

	/** Whether a turn is followed. */
	get isRunning(): boolean {
		return this.#isRunning;
	}

	/** A turn is followed from here on, also one from before a restart. */
	begin(): void {
		this.#isRunning = true;
	}

	/** The turn is over. */
	end(): void {
		this.#isRunning = false;
	}

	/** The first message Claude was given that its transcript doesn't have yet. */
	get waiting(): string | undefined {
		return this.#awaited[0];
	}

	/** Whether everything was typed. */
	get isTyped(): boolean {
		return this.#outbox.length === 0;
	}

	/** Claude has `texts`, and its transcript will say so. */
	expect(...texts: string[]): void {
		this.#awaited.push(...texts);
	}

	/** The transcript has `text` as a message; whether it is one Claude was given from here. */
	heard(text: string): boolean {
		const left = this.#awaited.filter((one) => !isSame(one, text) && !text.includes(one.trim()));
		const isOwn = left.length < this.#awaited.length;
		this.#awaited = left;
		return isOwn;
	}

	/** Waits for no message any more. */
	forget(): void {
		this.#awaited = [];
	}

	/** Pi is told of `calls`. */
	took(calls: readonly ClaudeCall[]): void {
		for (const call of calls) this.#open.set(call.id, call);
	}

	call(step: string): ClaudeCall | undefined {
		return this.#open.get(step);
	}

	/** The steps that still go on. The others are done with. */
	unfinished(): ClaudeCall[] {
		for (const id of this.#open.keys()) if (this.results.has(id)) this.#open.delete(id);
		return [...this.#open.values()];
	}

	/** Pi has the step's result. */
	finished(step: string): void {
		this.#open.delete(step);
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

	/** The transcript's messages that aren't in the chat yet: they were typed in the terminal. */
	unread(): string[] {
		return this.#queue.flatMap(({ event }) => (event.kind === "prompt" ? [event.text] : []));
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

	/** Types what waits, unless a dialog is open or the turn is stopped. */
	flush(): Promise<void> {
		this.#typing = this.#flush();
		return this.#typing;
	}

	async #flush(): Promise<void> {
		const [first] = this.#outbox;
		if (first === undefined) return;
		const session = await this.session(true);
		if (session?.pid === undefined)
			throw new Error("The Claude Code session ended before it took your message. Send it again.");
		if (session.isAsking) return;
		const before = this.#draft;
		// Where typing fails halfway, both may be in the input; clearing what isn't there does nothing.
		this.#draft = `${before}\n${first}`;
		const { isSent, draft } = await this.cli.say(session, first, before, () => this.#isRunning);
		this.#draft = draft;
		if (isSent) {
			this.#outbox.shift();
			this.movedAt = Date.now();
		}
	}

	/**
	 * Goes on in the session with `text`, by whatever way it can take it. `isChoiceLeft`: the model and effort have to
	 * wait, as a session at work, or in a terminal, keeps its own.
	 */
	async send(
		text: string,
		choice: ClaudeChoice,
		isOtherChoice: boolean,
		folder: () => Promise<string>,
	): Promise<{ readonly session: string; readonly isChoiceLeft: boolean }> {
		this.#awaited.push(text);
		const session = await this.session(true);
		if (session?.pid !== undefined && isOtherChoice && session.id !== undefined && !session.isWorking) {
			// Another model or effort is taken at a start only.
			await this.cli.stop(session.id);
			for (let tries = 0; (await this.session(true))?.pid !== undefined && tries < 50; tries++) await sleep(100);
		} else if (session?.pid !== undefined) {
			this.#outbox.push(text);
			await this.flush();
			return { session: this.sessionId, isChoiceLeft: isOtherChoice };
		}
		// One Claude has taken off its list still has its transcript.
		const cwd = session?.cwd ?? (await folder());
		const goesOnAs = await sessionIdOf(this.cli, await this.cli.resume(this.sessionId, cwd, text, choice));
		// Claude has it now, also where a Stop came meanwhile and forgot it.
		this.#awaited = [text];
		return { session: goesOnAs, isChoiceLeft: false };
	}

	/** Claude's own Stop, where it still works; whether it did. */
	async interrupt(): Promise<boolean> {
		this.#isRunning = false;
		// What is being typed stops before Enter, or was sent and must be stopped.
		await this.#typing.catch(() => {});
		const wasSent = this.#awaited.length > this.#outbox.length;
		this.#awaited = [];
		this.#outbox = [];
		this.#open.clear();
		let session = await this.session(true);
		for (let tries = 0; wasSent && session?.isWorking === false && tries < 10; tries++) {
			await sleep(200);
			session = await this.session(true);
		}
		if (session?.pid === undefined) return false;
		if (session.isWorking) await this.cli.interrupt(session);
		if (this.#draft !== "" && !session.isAsking) {
			await this.cli.clear(session, this.#draft);
			this.#draft = "";
		}
		return session.isWorking;
	}

	/** An ask no other step has taken: that of `call`, or one of a subagent's or of a step Pi doesn't show yet. */
	async claim(call: { readonly name: string; readonly input: unknown }): Promise<ClaudeAsk | undefined> {
		const free = (await asksOf(this.sessionId)).filter(({ id }) => !this.#claimed.has(id));
		const own = free.find(({ tool }) => tool === call.name);
		// Another open step's ask is that step's to show.
		const ask = own ?? free.find(({ tool }) => ![...this.#open.values()].some(({ name }) => name === tool));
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
