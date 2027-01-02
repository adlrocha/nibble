// Answers kept for a while, so that a page's reads and its refreshes ask GitHub once.

/** Answers by key, each asked once while it is young; a failure is forgotten at once. */
export class Reads<T> {
	readonly #max: number;
	readonly #kept = new Map<string, { readonly at: number; readonly answer: Promise<T> }>();

	/** Keeps the `max` keys asked last. */
	constructor(max: number) {
		this.#max = max;
	}

	/** Forgets every answer: what they were read from changed. */
	clear(): void {
		this.#kept.clear();
	}

	/** The answer for `key`, asked again with `read` when the kept one is older than `age` milliseconds. */
	get(key: string, age: number, read: () => Promise<T>, now = Date.now()): Promise<T> {
		const kept = this.#kept.get(key);
		if (kept !== undefined && now - kept.at < age) {
			this.#kept.delete(key);
			this.#kept.set(key, kept);
			return kept.answer;
		}
		const answer = read();
		const entry = { at: now, answer };
		this.#kept.delete(key);
		this.#kept.set(key, entry);
		answer.catch(() => {
			if (this.#kept.get(key) === entry) this.#kept.delete(key);
		});
		for (const oldest of this.#kept.keys()) {
			if (this.#kept.size <= this.#max) break;
			this.#kept.delete(oldest);
		}
		return answer;
	}
}

/** Runs at most `max` at once; the rest wait their turn. */
export class Turns {
	#free: number;
	readonly #waiting: (() => void)[] = [];

	constructor(max: number) {
		this.#free = max;
	}

	async run<T>(work: () => Promise<T>): Promise<T> {
		if (this.#free > 0) this.#free -= 1;
		else await new Promise<void>((resolve) => this.#waiting.push(resolve));
		try {
			return await work();
		} finally {
			const next = this.#waiting.shift();
			if (next === undefined) this.#free += 1;
			else next();
		}
	}
}
