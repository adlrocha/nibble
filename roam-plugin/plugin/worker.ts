// Copies the session's conversations to nibble's sessions folder while its worker is open. The files themselves say how
// far each copy got, so a worker started later catches up on whatever an earlier one missed.

import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	awaitWithContext,
	type Context,
	contribute,
	defineFacet,
	type RegistryValue,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type ConversationRecord,
	type Cursor,
	type EntryId,
	WorkerBusy,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { nibblePlugin } from "./plugin.ts";
import { sessionsRoot, Transcript } from "./transcript.ts";

export default defineFacet((host) => {
	contribute(host, nibblePlugin.id("copier"), (self) => {
		const runtime = self.registry(WorkerRuntime);
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const busy = self.writable(0);
		// Keeps the worker from stopping halfway through a copy.
		self.contribute(WorkerBusy, busy);
		self.onLive(async (ctx) => {
			const copier = new Copier(runtime.value.session, settings, (count) => busy.set(count));
			const opened = await harness.watch(ctx);
			try {
				opened.start(async () => copier.attach(harness.value));
				copier.attach(harness.value);
				await copier.run(ctx);
			} catch (error) {
				if (!ctx.abortSignal?.aborted) throw error;
			} finally {
				copier.detach();
				await opened.stop();
			}
		});
	});
});

const PAGE = 32;
const RETRY_MS = 5000;

class Copier {
	readonly #session: string;
	readonly #settings: RegistryValue<SessionSettings | null | undefined>;
	readonly #busy: (count: number) => void;
	readonly #files = new Map<ConversationId, Transcript>();
	#harness: OpenHarness | undefined;
	#observation: { detach(): void } | undefined;
	#wake = Promise.withResolvers<void>();

	constructor(
		session: string,
		settings: RegistryValue<SessionSettings | null | undefined>,
		busy: (count: number) => void,
	) {
		this.#session = session;
		this.#settings = settings;
		this.#busy = busy;
	}

	attach(harness: OpenHarness | undefined): void {
		this.detach();
		this.#harness = harness;
		this.#observation = harness?.durable.observeCommits({
			advance: ({ changes }) => {
				if (changes.some((change) => change.type === "entry")) this.#wake.resolve();
			},
			end: () => {},
		});
		this.#wake.resolve();
	}

	detach(): void {
		this.#observation?.detach();
		this.#observation = undefined;
		this.#harness = undefined;
	}

	async run(context: Context): Promise<void> {
		for (;;) {
			await awaitWithContext(this.#wake.promise, context);
			this.#wake = Promise.withResolvers();
			const harness = this.#harness;
			if (harness === undefined || harness.closing) continue;
			this.#busy(1);
			try {
				await this.#copyAll(harness, context);
			} catch (error) {
				if (context.abortSignal?.aborted) throw error;
				// What was on disk may be half of a write: read each file again before going on.
				this.#files.clear();
				if (harness.closing) continue;
				reportError("nibble: copying the session failed", error, context);
				await delay(RETRY_MS, undefined, { signal: context.abortSignal });
				this.#wake.resolve();
			} finally {
				if (!context.abortSignal?.aborted) this.#busy(0);
			}
		}
	}

	async #copyAll(harness: OpenHarness, context: Context): Promise<void> {
		let cursor: Cursor | undefined;
		do {
			const page = await harness.durable.commit((tx) => tx.scanConversations({}, PAGE, cursor), context);
			for (const record of page.items) await this.#copy(harness, record, context);
			cursor = page.next;
		} while (cursor !== undefined);
	}

	async #copy(harness: OpenHarness, record: ConversationRecord, context: Context): Promise<void> {
		const conversation = await harness.durable.conversation(record.id, context);
		if (conversation === undefined) return;
		const newest = (await conversation.entries({}, 1, undefined, context)).items[0]?.id ?? 0;
		const file = await this.#file(record);
		if (file.through > newest) await file.startOver();
		// A fork's inherited messages are in the conversation it came from.
		const inherited = record.parent?.at ?? 0;
		if (Math.max(file.through, inherited) >= newest) return;
		const cwd = (await harness.location(conversationKey(record.id), context))?.folder ?? "";
		for (;;) {
			const minEntryId = (Math.max(file.through, inherited) + 1) as EntryId;
			const page = await conversation.entries({ minEntryId, order: "ascending" }, PAGE, undefined, context);
			if (page.items.length === 0) return;
			await file.append(page.items, cwd);
		}
	}

	async #file(record: ConversationRecord): Promise<Transcript> {
		const known = this.#files.get(record.id);
		if (known !== undefined) return known;
		// The session's main conversation goes by the session's id, so nibble and Pi Roam name it alike.
		const settings = this.#settings.value;
		const main = settings?.known ? conversationKey(record.id) === settings.main : record.owner === undefined;
		const id = main ? this.#session : `${this.#session}-${record.id}`;
		const file = await Transcript.open(join(sessionsRoot(), this.#session), id);
		this.#files.set(record.id, file);
		return file;
	}
}
