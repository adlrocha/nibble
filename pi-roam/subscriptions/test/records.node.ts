// Usage records as Omarchy writes them, in a state folder of the test's own.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let state: string | undefined;
process.on("exit", () => state && rmSync(state, { recursive: true, force: true }));

const HOUR = 60 * 60 * 1000;

/** A record with the fields the plugin reads, and the account name it must not pass on. */
function record(id: string, name: string, more: object = {}): object {
	return {
		schemaVersion: 1,
		id,
		name,
		ready: true,
		tierLabel: "",
		usageStatusText: "",
		authHelpText: "",
		limits: [],
		limitsFetchedAt: Date.now() - HOUR,
		accountName: "someone@example.com",
		...more,
	};
}

const limit = (label: string, percent: number, resetsIn: number) => ({
	label,
	percent,
	resetsAt: new Date(Date.now() + resetsIn).toISOString(),
});

/** Points the server at a new state folder; `files` are its records, as text or as what to write as JSON. */
export async function write(files: Readonly<Record<string, unknown>>): Promise<void> {
	if (state !== undefined) rmSync(state, { recursive: true, force: true });
	state = mkdtempSync(join(tmpdir(), "subscriptions-"));
	process.env.XDG_STATE_HOME = state;
	const folder = join(state, "omarchy", "agents", "usage");
	mkdirSync(folder, { recursive: true });
	for (const [file, content] of Object.entries(files))
		writeFileSync(join(folder, file), typeof content === "string" ? content : JSON.stringify(content));
}

/** One plan in use, one used up, one whose window has reset since, one signed out, and agents not to show. */
export async function writeUsual(): Promise<void> {
	await write({
		"zai.json": record("zai", "Z.ai", {
			tierLabel: "Pro",
			limits: [limit("Session (5-hour)", 0.58, 2 * HOUR + 60_000), limit("Weekly (7-day)", 0.95, 50 * HOUR)],
		}),
		"opencode.json": record("opencode", "OpenCode", { limits: [limit("Monthly", 1, 50 * HOUR)] }),
		"claude.json": record("claude", "Claude", { limits: [limit("Session (5-hour)", 1, -HOUR)] }),
		"grok.json": record("grok", "Grok", {
			limitsFetchedAt: 0,
			usageStatusText: "Sign-in expired",
			authHelpText: "Start Grok to refresh it.",
		}),
		"codex.json": record("codex", "Codex", { ready: false, usageStatusText: "Waiting for auth" }),
		"local.json": record("local", "Local models"),
		".zai.Ab12": "half a rec",
	});
}

/** A machine without Omarchy. */
export async function writeNothing(): Promise<void> {
	await write({});
	rmSync(join(state!, "omarchy"), { recursive: true });
}

/** A file where the records' folder should be, so that every read fails. */
export async function writeUnreadable(): Promise<void> {
	await writeNothing();
	mkdirSync(join(state!, "omarchy", "agents"), { recursive: true });
	writeFileSync(join(state!, "omarchy", "agents", "usage"), "");
}
