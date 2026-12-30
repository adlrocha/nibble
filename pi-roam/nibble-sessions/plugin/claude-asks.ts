// What Claude Code asks a person before it goes on, passed from its PermissionRequest hook to Pi through a private
// folder. The hook writes `<pid>.<time>.json` and waits for `<pid>.<time>.answer`; the dialog in the terminal stays open
// all the while, and whichever is answered first counts. Without the folder (no Pi, or a sandbox) the hook does nothing.
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type ClaudeAsk = {
	readonly id: string;
	readonly sessionId: string;
	readonly tool: string;
	readonly input: Record<string, unknown>;
};

/** The folder both sides use; the hook in `scripts/setup-claude-hooks.sh` names the same one. */
export function asksFolder(): string {
	// A Mac has no runtime folder; its temporary one is the user's alone too.
	const mac = process.platform === "darwin" ? process.env.TMPDIR : undefined;
	return join(process.env.XDG_RUNTIME_DIR || mac || `/run/user/${process.getuid?.() ?? 0}`, "nibble-claude-asks");
}

export async function openAsks(): Promise<void> {
	await mkdir(asksFolder(), { recursive: true, mode: 0o700 });
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** What `sessionId` waits for now, the oldest first. */
export async function asksOf(sessionId: string): Promise<ClaudeAsk[]> {
	const names = await readdir(asksFolder()).catch(() => []);
	const asks = await Promise.all(
		names
			.filter((name) => /^\d+\.\d+\.json$/.test(name))
			.sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1]))
			.map(async (name): Promise<ClaudeAsk | undefined> => {
				const path = join(asksFolder(), name);
				// Killed too hard to clean up after itself.
				if (!isAlive(Number(name.split(".")[0]))) {
					await rm(path, { force: true });
					return undefined;
				}
				try {
					const asked = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
					if (asked.session_id !== sessionId || typeof asked.tool_name !== "string") return undefined;
					const input = typeof asked.tool_input === "object" && asked.tool_input !== null ? asked.tool_input : {};
					return {
						id: name.slice(0, -".json".length),
						sessionId,
						tool: asked.tool_name,
						input: input as Record<string, unknown>,
					};
				} catch {
					// Answered in the terminal, or gone, between the listing and the read.
					return undefined;
				}
			}),
	);
	return asks.filter((ask) => ask !== undefined);
}

export type ClaudeDecision =
	| { readonly behavior: "allow"; readonly input?: Record<string, unknown> }
	| { readonly behavior: "deny"; readonly message: string };

/** Answers the hook, all at once so it never reads half of it. */
export async function answerAsk(ask: ClaudeAsk, decision: ClaudeDecision): Promise<void> {
	const path = join(asksFolder(), `${ask.id}.answer`);
	const said =
		decision.behavior === "allow"
			? { behavior: "allow", ...(decision.input === undefined ? {} : { updatedInput: decision.input }) }
			: { behavior: "deny", message: decision.message };
	await writeFile(
		`${path}.tmp`,
		JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: said } }),
		{ mode: 0o600 },
	);
	await rename(`${path}.tmp`, path);
}
