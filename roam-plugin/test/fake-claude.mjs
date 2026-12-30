#!/usr/bin/env node
// A stand-in for Claude Code: its roster, its background sessions with transcripts, `attach` on a terminal, and the
// permission hook. A prompt says what the session does: "say X", "run X" (a tool call), "ask X" (one that needs a
// permission), "choose A or B" (a question), "slow X" (works until interrupted),
// "together X" (three tool calls at once); anything else is answered "Did: …".
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

class Interrupted extends Error {}
const root = process.env.FAKE_CLAUDE;
const sessions = join(root, "sessions");
mkdirSync(sessions, { recursive: true });
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fileOf = (id) => join(sessions, `${id}.json`);
const read = (id) => JSON.parse(readFileSync(fileOf(id), "utf8"));
/** Whole or not at all: other processes read the file meanwhile. */
const save = (row) => {
	const written = `${fileOf(row.id)}.${process.pid}`;
	writeFileSync(written, JSON.stringify(row));
	renameSync(written, fileOf(row.id));
};
const inbox = (id) => join(sessions, `${id}.in`);
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const alive = (pid) => {
	try {
		return pid !== undefined && process.kill(pid, 0);
	} catch {
		return false;
	}
};
const rows = () =>
	readdirSync(sessions)
		.filter((name) => name.endsWith(".json"))
		.map((name) => JSON.parse(readFileSync(join(sessions, name), "utf8")));

if (args[0] !== "agents" && args[0] !== "serve") appendFileSync(join(root, "log"), `${JSON.stringify(args)}\n`);

if (args[0] === "agents") {
	const list = rows().map(({ pid, ...row }) => (alive(pid) ? { ...row, pid } : { ...row, status: undefined }));
	process.stdout.write(JSON.stringify(list));
} else if (
	args[0] === "--bg" &&
	(process.cwd() === process.env.HOME || existsSync(join(process.cwd(), ".untrusted")))
) {
	// As Claude Code 2.1.357 says it.
	process.stderr.write(
		process.cwd() === process.env.HOME
			? "Workspace not trusted. The home directory is trusted one session at a time — start this from an interactive terminal there, or from a project directory.\n"
			: `Workspace not trusted. Run \`claude\` in ${process.cwd()} once and accept the trust prompt, then retry.\n`,
	);
	process.exitCode = 1;
} else if (args[0] === "--bg") {
	const prompt = args[args.indexOf("--") + 1];
	const resumed = after("--resume");
	if (existsSync(join(root, "slow-start"))) await sleep(1_500);
	const row = rows().find(({ sessionId }) => sessionId === resumed) ?? {
		kind: "background",
		id: randomUUID().slice(0, 8),
		sessionId: resumed ?? randomUUID(),
		cwd: process.cwd(),
		name: prompt.slice(0, 40),
		startedAt: Date.now(),
	};
	appendFileSync(inbox(row.id), `${JSON.stringify(prompt)}\n`);
	const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", row.id], {
		detached: true,
		stdio: "ignore",
	});
	save({ ...row, state: "working", status: "busy", pid: child.pid });
	child.unref();
	process.stdout.write(`backgrounded · ${row.id} · ${row.name}\n`);
} else if (args[0] === "stop") {
	const row = read(args[1]);
	if (alive(row.pid)) process.kill(row.pid);
	save({ ...row, state: "stopped", status: undefined, pid: undefined });
} else if (args[0] === "rm") {
	rmSync(fileOf(args[1]));
} else if (args[0] === "attach") {
	if (existsSync(join(root, "slow-attach"))) await sleep(2_000);
	process.stdin.setRawMode(true);
	process.stdout.write("\u001b[?2004h> ");
	let typed = "";
	process.stdin.on("data", (bytes) => {
		typed += bytes.toString();
		if (typed === "\u001b") writeFileSync(join(sessions, `${args[1]}.stop`), "");
		if (!typed.startsWith("\u001b[200~") || !typed.endsWith("\u001b[201~\r")) return;
		appendFileSync(inbox(args[1]), `${JSON.stringify(typed.slice(6, -7))}\n`);
		typed = "";
	});
} else if (args[0] === "serve") await serve(args[1]);

async function serve(id) {
	const { sessionId, cwd } = read(id);
	const folder = join(process.env.HOME, ".claude", "projects", "fake");
	mkdirSync(folder, { recursive: true });
	const path = join(folder, `${sessionId}.jsonl`);
	const write = (record) =>
		appendFileSync(
			path,
			`${JSON.stringify({ uuid: randomUUID(), timestamp: new Date().toISOString(), cwd, ...record })}\n`,
		);
	const said = (block, stop) =>
		write({
			type: "assistant",
			message: {
				role: "assistant",
				content: [block],
				stop_reason: stop,
				usage: { input_tokens: 100, output_tokens: 5 },
			},
		});
	const set = (change) => existsSync(fileOf(id)) && save({ ...read(id), ...change });
	const stopped = () => existsSync(join(sessions, `${id}.stop`));
	const tool = async (name, input, act) => {
		const call = `toolu_${randomUUID()}`;
		said({ type: "tool_use", id: call, name, input }, "tool_use");
		const [content, is_error] = await act();
		write({
			type: "user",
			message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content, is_error }] },
		});
	};
	const asks = async (tool_name, tool_input) => {
		const asked = join(process.env.XDG_RUNTIME_DIR, "nibble-claude-asks", `${process.pid}.${Date.now()}`);
		set({ status: "waiting", waitingFor: "permission prompt", state: "blocked" });
		writeFileSync(`${asked}.json`, JSON.stringify({ session_id: sessionId, tool_name, tool_input }));
		const inTerminal = join(root, "terminal-says-yes");
		while (!existsSync(`${asked}.answer`) && !existsSync(inTerminal) && !stopped()) await sleep(20);
		if (stopped()) {
			rmSync(join(sessions, `${id}.stop`));
			rmSync(`${asked}.json`);
			write({ type: "user", message: { role: "user", content: "[Request interrupted by user for tool use]" } });
			set({ status: "idle", waitingFor: undefined, state: "done" });
			throw new Interrupted();
		}
		const decision = existsSync(`${asked}.answer`)
			? JSON.parse(readFileSync(`${asked}.answer`, "utf8")).hookSpecificOutput.decision
			: { behavior: "allow" };
		rmSync(`${asked}.json`);
		set({ status: "busy", waitingFor: undefined, state: "working" });
		return decision;
	};
	let at = 0;
	for (;;) {
		const lines = readFileSync(inbox(id), "utf8").trim().split("\n");
		const line = lines[at];
		if (line === undefined) {
			await sleep(20);
			if (!existsSync(fileOf(id))) return;
			continue;
		}
		at += 1;
		const prompt = JSON.parse(line);
		set({ state: "working", status: "busy" });
		write({ type: "user", origin: { kind: "human" }, message: { role: "user", content: prompt } });
		const [, verb, rest] = /(?:^|\n)(say|run|ask|twice|choose|slow|together) (.*)$/.exec(prompt) ?? [];
		let answer = `Did: ${prompt}`;
		if (verb === "say") answer = rest;
		if (verb === "run") {
			await tool("Bash", { command: rest, description: `Run ${rest}` }, async () => [`ran ${rest}`, false]);
			answer = `Ran ${rest}`;
		}
		if (verb === "together") {
			const made = [1, 2, 3].map((n) => ({ id: `toolu_${randomUUID()}`, n }));
			for (const { id, n } of made)
				said({
					type: "tool_use",
					id,
					name: "Bash",
					input: { command: `${rest} ${n}`, description: `${rest} ${n}` },
				});
			for (const { id, n } of made) {
				await sleep(700);
				const content = [{ type: "tool_result", tool_use_id: id, content: `ran ${rest} ${n}`, is_error: false }];
				write({ type: "user", message: { role: "user", content } });
			}
			answer = `Ran all of ${rest}`;
		}
		if (verb === "ask" || verb === "twice") {
			const isDone = await tool(
				verb === "ask" ? "Bash" : "Agent",
				{ command: rest, description: rest, prompt: rest },
				async () => {
					let decision;
					for (const command of verb === "ask" ? [rest] : [`${rest} 1`, `${rest} 2`])
						decision = await asks("Bash", { command, description: rest });
					answer = decision.behavior === "allow" ? `Allowed ${rest}` : `Denied: ${decision.message}`;
					return [answer, decision.behavior !== "allow"];
				},
			).then(
				() => true,
				(error) => {
					if (!(error instanceof Interrupted)) throw error;
					return false;
				},
			);
			if (!isDone) continue;
		}
		if (verb === "choose") {
			const options = rest.split(" or ").map((label) => ({ label, description: `Take ${label}` }));
			const input = { questions: [{ question: "Which one?", header: "Pick", multiSelect: false, options }] };
			await tool("AskUserQuestion", input, async () => {
				const { updatedInput } = await asks("AskUserQuestion", input);
				answer = `You chose ${updatedInput.answers["Which one?"]}`;
				return [answer, false];
			});
		}
		if (verb === "slow") {
			said({ type: "text", text: "Working on it" }, null);
			while (!stopped()) await sleep(20);
			rmSync(join(sessions, `${id}.stop`));
			write({
				type: "user",
				message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
			});
			set({ state: "done", status: "idle" });
			continue;
		}
		said({ type: "text", text: answer }, "end_turn");
		write({ type: "system", subtype: "turn_duration", durationMs: 1 });
		set({ state: "done", status: "idle" });
	}
}
