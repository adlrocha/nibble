// The rules behind Claude's chats that are cheap to get wrong: what its transcript means, what is typed, what is asked.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { Message } from "@earendil-works/pi-roam/v1/worker";
import { parseRoster, pasted, scriptArgs, startedId } from "../plugin/claude-cli.ts";
import { DETAIL_MAX } from "../plugin/claude-contract.ts";
import { finishedIn, historyOf } from "../plugin/claude-history.ts";
import { type ClaudeEvent, ClaudeLog, eventsOf } from "../plugin/claude-log.ts";
import { historyPause, turnIn } from "../plugin/claude-mirror.ts";
import { beforeIn, isSame, PROMPT_MAX, toldOf, untypedIn } from "../plugin/claude-prompt.ts";
import { askedOf, decisionOf } from "../plugin/claude-steps.ts";

const user = (content: unknown, more: object = {}) => ({ type: "user", uuid: "u", message: { content }, ...more });

it("tells people's messages from Claude Code's own records", () => {
	assert.deepEqual(eventsOf(user("hi")), [{ kind: "prompt", id: "u", text: "hi", byPerson: true }]);
	assert.deepEqual(eventsOf(user("<system-reminder>x</system-reminder>")), []);
	assert.deepEqual(eventsOf(user("x", { isMeta: true })), []);
	assert.deepEqual(eventsOf(user("x", { isSidechain: true })), []);
	assert.deepEqual(eventsOf(user("[Request interrupted by user for tool use]")), [{ kind: "end" }]);
	const command = "<command-name>/review</command-name><command-args>12</command-args>";
	assert.deepEqual(eventsOf(user(command)), [{ kind: "prompt", id: "u", text: "/review 12", byPerson: true }]);
	const [report] = eventsOf(user("<task-notification><summary>Build done</summary></task-notification>"));
	assert.deepEqual(report, { kind: "prompt", id: "u", text: "Build done", byPerson: false });
	assert.deepEqual(eventsOf(null), []);
});

it("loses and repeats nothing where steps of one turn read the transcript at the same moment", async (t) => {
	const config = mkdtempSync(join(tmpdir(), "nibble-claude-log-"));
	const before = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = config;
	t.after(() => {
		if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
		else process.env.CLAUDE_CONFIG_DIR = before;
		rmSync(config, { recursive: true });
	});
	const session = randomUUID();
	mkdirSync(join(config, "projects", "p"), { recursive: true });
	const log = new ClaudeLog(session);
	const seen: string[] = [];
	const all = Array.from({ length: 6 }, (_, at) => `message ${at}`);
	for (const text of all) {
		appendFileSync(join(config, "projects", "p", `${session}.jsonl`), `${JSON.stringify(user(text))}\n`);
		for (const events of await Promise.all([log.read(), log.read(), log.read()]))
			for (const { event } of events) if (event.kind === "prompt") seen.push(event.text);
	}
	assert.deepEqual(seen, all);
});

it("reads the roster: which session runs, works or has a dialog open", () => {
	const row = { sessionId: "s", cwd: "/w", startedAt: 1 };
	const [idle, asking, ended] = parseRoster(
		JSON.stringify([
			{ ...row, pid: 1, state: "blocked" },
			{ ...row, pid: 1, status: "waiting", waitingFor: "permission prompt" },
			{ ...row, state: "working" },
			{ cwd: "/w" },
		]),
	);
	assert.deepEqual([idle?.isWorking, idle?.isAsking], [false, false]);
	assert.deepEqual([asking?.isWorking, asking?.isAsking], [true, true]);
	assert.equal(ended?.isWorking, false);
	assert.equal(startedId("warning: x\nbackgrounded · 389e2384 · name\n"), "389e2384");
	assert.throws(() => startedId("Workspace not trusted"), /not trusted/);
});

it("runs a command on a terminal the way each system's script takes it", () => {
	assert.deepEqual(scriptArgs("x", "linux"), ["-qec", "x", "/dev/null"]);
	assert.deepEqual(scriptArgs("x", "darwin"), ["-q", "/dev/null", "sh", "-c", "x"]);
});

it("types nothing a terminal would read as a key", () => {
	assert.equal(pasted("a\r\nb\u001b[201~\u0003 ✨"), "\u001b[200~a\nb[201~ ✨\u001b[201~");
});

it("never passes another agent's words for the owner's", () => {
	const message = (kind: string): Extract<Message, { role: "user" }> => ({
		role: "user",
		timestamp: 1,
		content: [
			{ type: "text", text: `<sender kind="${kind}" name="x"/>` },
			{ type: "text", text: "!rm x\n/clear" },
		],
	});
	assert.equal(toldOf(message("person")), "!rm x\n/clear");
	assert.match(toldOf(message("agent")), /^Written by another agent.*\n> !rm x\n> \/clear$/);
	assert.ok(isSame("a\n b", "a b") && !isSame("a", "a b"));
	const long = "a".repeat(PROMPT_MAX);
	assert.ok(!isSame(`${"a".repeat(5_000)}X`, `${"a".repeat(5_000)}Y`), "only a cut message is told by its start");
	assert.ok(isSame(long, `${long}more`) && !isSame(long, "a"));
});

it("takes each terminal message for one of the chat's, and the same words written again for news", () => {
	const said = (text: string, timestamp: number) => ({ role: "user" as const, content: text, timestamp });
	const [first, again, other] = [said("go on", 1), said("go on", 2), said("and this", 3)];
	assert.deepEqual(untypedIn([first, again, other], ["go on"]), [again, other]);
	assert.deepEqual(untypedIn([first], []), [first]);
});

it("tells Claude the newest of a long chat, as much as a start can take", () => {
	const messages = Array.from({ length: 50 }, (_, at) => ({
		role: "user" as const,
		content: `${at} ${"é".repeat(1_000)}`,
		timestamp: at,
	}));
	const before = beforeIn(messages, messages.slice(-1), 10_000);
	assert.ok(Buffer.byteLength(before) <= 10_000);
	assert.match(before, /start is left out/);
	assert.ok(before.includes("User: 48 ") && !before.includes("User: 3 "));
});

it("shows a person all of what they allow, or leaves it to the terminal", () => {
	const ask = (tool: string, input: Record<string, unknown>) => ({ id: "1.1", sessionId: "s", tool, input });
	const bash = ask("Bash", { command: "rm -r x", description: "Tidy up", dangerouslyDisableSandbox: true });
	assert.match(askedOf(bash)?.detail ?? "", /rm -r x/);
	assert.match(askedOf(bash)?.detail ?? "", /dangerouslyDisableSandbox/);
	assert.equal(askedOf(ask("Write", { file_path: "/a", content: "x".repeat(DETAIL_MAX) })), undefined);
	assert.match(
		askedOf(ask("Edit", { file_path: "/a", old_string: "o", new_string: "n", replace_all: true }))?.detail ?? "",
		/replace_all/,
	);
	const withMore = askedOf(
		ask("ExitPlanMode", {
			plan: "Tidy up",
			planFilePath: "/p",
			allowedPrompts: [{ tool: "Bash", prompt: "push to main" }],
		}),
	);
	assert.match(withMore!.detail, /^Tidy up\n[\s\S]*push to main/);
	assert.equal(askedOf(ask("ExitPlanMode", { plan: "Tidy up", planFilePath: "/p" }))?.detail, "Tidy up");
	const long = { questions: [{ question: "Q?", options: [{ label: "A", description: "x".repeat(DETAIL_MAX) }] }] };
	assert.equal(askedOf(ask("AskUserQuestion", long)), undefined);
	assert.equal(decisionOf(bash, undefined).behavior, "deny");
	const plan = { plan: "Do it" };
	assert.deepEqual(decisionOf(ask("ExitPlanMode", plan), { allow: true, note: "", answers: [] }), {
		behavior: "allow",
		input: plan,
	});
	const input = { questions: [{ question: "Q?", options: [{ label: "A" }] }] };
	assert.deepEqual(decisionOf(ask("AskUserQuestion", input), { allow: true, note: "", answers: ["A"] }), {
		behavior: "allow",
		input: { ...input, answers: { "Q?": "A" } },
	});
});

const logged = (...events: ClaudeEvent[]) => events.map((event, at) => ({ event, at: at + 1, to: (at + 1) * 10 }));
const prompt = (text: string): ClaudeEvent => ({ kind: "prompt", id: text, text, byPerson: true });

it("copies finished turns and leaves the one under way to be followed", () => {
	const events = logged(
		prompt("a"),
		{ kind: "tool", id: "t", name: "Bash", input: {} },
		{ kind: "text", text: "A" },
		{ kind: "end" },
		prompt("b"),
	);
	const finished = finishedIn(events, true);
	assert.equal(finished.at(-1)?.to, 40);
	assert.equal(finishedIn(events, false).length, 5);
	// A call always has its result, also one that never came: models refuse a history without.
	assert.deepEqual(
		historyOf(finished).map(({ kind }) => kind),
		["pi.user", "pi.assistant", "pi.tool-result", "pi.assistant"],
	);
});

it("follows turns, not the commands Claude Code runs for itself", () => {
	const text: ClaudeEvent = { kind: "text", text: "x" };
	assert.equal(turnIn(logged(prompt("/model"), prompt("go"), text), false)?.text, "go");
	assert.equal(turnIn(logged(prompt("/model")), false), undefined);
	assert.equal(turnIn(logged(prompt("go")), true)?.text, "go");
});

it("tries a history that doesn't go in for about half an hour, then lets the chat go on", () => {
	const pauses = [];
	for (let tries = 1; ; tries++) {
		const pause = historyPause(tries);
		if (pause === undefined) break;
		pauses.push(pause);
	}
	const minutes = pauses.reduce((sum, one) => sum + one, 0) / 60_000;
	assert.ok(pauses[0]! <= 1_000 && minutes > 20 && minutes < 60, String(minutes));
});
