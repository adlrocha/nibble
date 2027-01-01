// The usage records Omarchy's agents panel keeps, one JSON file per agent. Omarchy asks the providers and holds the
// sign-ins; this only reads what it wrote. Its format: /usr/share/omarchy/shell/plugins/agents/README.md.
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";
import type { Limit, Subscription } from "./contract.ts";

/** Where Omarchy writes the records. */
export const recordsFolder = (): string =>
	join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "omarchy", "agents", "usage");

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);
/** A moment Omarchy wrote as milliseconds; `null` when it gave none. */
const momentOf = (ms: unknown): EpochMs | null =>
	typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? (Math.floor(ms) as EpochMs) : null;
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function limitOf(value: unknown): Limit {
	if (!isObject(value) || typeof value.percent !== "number" || !Number.isFinite(value.percent))
		throw new Error("not a limit");
	return {
		label: text(value.label),
		used: Math.max(0, value.percent),
		resetsAt: momentOf(Date.parse(text(value.resetsAt))),
	};
}

/** The subscription a record tells of; `undefined` for an agent that isn't used here or has no plan to show. */
export function subscriptionOf(id: string, record: unknown): Subscription | undefined {
	if (!isObject(record)) throw new Error("not a usage record");
	const limits = Array.isArray(record.limits) ? record.limits.map(limitOf) : [];
	const problem = [text(record.usageStatusText), text(record.authHelpText)].filter((part) => part !== "").join(". ");
	if (record.ready !== true) return undefined;
	// Without a limit, only a plan that has a problem is worth a row; a prepaid account has no limits to miss.
	const prepaid = isObject(record.balance) || isObject(record.spend);
	if (limits.length === 0 && (problem === "" || prepaid)) return undefined;
	return {
		id,
		name: text(record.name) || id,
		plan: text(record.tierLabel),
		limits,
		problem,
		checkedAt: momentOf(record.limitsFetchedAt),
	};
}

/** Every subscription in `folder`, by name; none where Omarchy keeps no records. */
export async function readSubscriptions(folder = recordsFolder()): Promise<Subscription[]> {
	let files: string[];
	try {
		files = await readdir(folder);
	} catch (error) {
		if (isObject(error) && error.code === "ENOENT") return [];
		throw error;
	}
	// Omarchy writes to a hidden file first, then moves it into place.
	const records = files.filter((file) => file.endsWith(".json") && !file.startsWith("."));
	const found = await Promise.all(
		records.map(async (file) => {
			const id = basename(file, ".json");
			try {
				return subscriptionOf(id, JSON.parse(await readFile(join(folder, file), "utf8")));
			} catch {
				// One broken record says so in its own row and leaves the others readable.
				return { id, name: id, plan: "", limits: [], problem: `Couldn't read ${file}`, checkedAt: null };
			}
		}),
	);
	return found.filter((one) => one !== undefined).sort((a, b) => a.name.localeCompare(b.name));
}
