// How Claude's own tool calls read in Pi: a step's title and what it was given, and what a person is asked about it.
import type { ClaudeAsk, ClaudeDecision } from "./claude-asks.ts";
import {
	type AskedQuestion,
	type ClaudeAnswered,
	type ClaudeAsked,
	DETAIL_MAX,
	HEADER_MAX,
	LABEL_MAX,
	QUESTION_MAX,
} from "./claude-contract.ts";
import { FOLDER_STEP } from "./claude-folder.ts";

const TITLE_MAX = 300;
const CODE_MAX = 20_000;

type Input = Readonly<Record<string, unknown>>;
export const inputOf = (value: unknown): Input =>
	typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Input) : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const line = (words: string): string => words.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);

export type StepKind = "command" | "read" | "edit" | "search" | "agent" | "tool";
export type StepWords = {
	/** What it is about: a command, a file, a search. */
	readonly title: string;
	readonly kind: StepKind;
	readonly file: string;
};

export function wordsOf(tool: string, given: unknown): StepWords {
	const input = inputOf(given);
	const file = text(input.file_path) || text(input.notebook_path);
	switch (tool) {
		case "Bash":
			return { title: line(text(input.description) || text(input.command)), kind: "command", file: "" };
		case "Read":
			return { title: nameOf(file), kind: "read", file };
		case "Edit":
		case "MultiEdit":
		case "Write":
		case "NotebookEdit":
			return { title: nameOf(file), kind: "edit", file };
		case "Grep":
		case "Glob":
			return { title: line(text(input.pattern)), kind: "search", file: "" };
		case "WebSearch":
			return { title: line(text(input.query)), kind: "search", file: "" };
		case "WebFetch":
			return { title: line(text(input.url)), kind: "read", file: "" };
		case "Agent":
		case "Task":
			return { title: line(text(input.description) || "Subagent"), kind: "agent", file: "" };
		case "AskUserQuestion":
			return { title: "Question", kind: "tool", file: "" };
		case "ExitPlanMode":
			return { title: "Plan", kind: "tool", file: "" };
		case FOLDER_STEP:
			return { title: "Folder", kind: "tool", file: "" };
		case "Skill":
			return { title: line(`Skill ${text(input.skill)}`), kind: "tool", file: "" };
		default: {
			// mcp__server__some_tool
			const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
			return {
				title: name === undefined ? tool : `${server}: ${name.replaceAll("_", " ")}`,
				kind: "tool",
				file: "",
			};
		}
	}
}

const marked = (words: string, mark: "+" | "-"): string => (words === "" ? "" : words.replace(/^/gm, mark));

/** What a call was given, as code. */
export function codeOf(tool: string, given: unknown): { readonly input: string; readonly language: string } {
	const input = inputOf(given);
	const cut = (code: string, language: string) => ({ input: code.slice(0, CODE_MAX), language });
	if (tool === "Bash") return cut(text(input.command), "bash");
	if (tool === "Edit")
		return cut(`${marked(text(input.old_string), "-")}\n${marked(text(input.new_string), "+")}`, "diff");
	if (tool === "Write") return cut(marked(text(input.content), "+"), "diff");
	if (tool === "Read") return cut("", "json");
	if (tool === "Agent" || tool === "Task") return cut(text(input.prompt), "markdown");
	return cut(Object.keys(input).length === 0 ? "" : JSON.stringify(input, null, 2), "json");
}

function questionsIn(input: Input): AskedQuestion[] {
	return (Array.isArray(input.questions) ? input.questions : []).map((one): AskedQuestion => {
		const { question, header, multiSelect, options } = inputOf(one);
		return {
			question: text(question),
			header: text(header),
			many: multiSelect === true,
			options: (Array.isArray(options) ? options : []).map((option) => {
				const { label, description } = inputOf(option);
				return { label: text(label), about: text(description) };
			}),
		};
	});
}

/** What a person is asked; `undefined`: too long to be shown whole, so only the terminal can. */
export function askedOf({ tool, input }: ClaudeAsk): ClaudeAsked | undefined {
	if (tool === "AskUserQuestion") {
		const questions = questionsIn(input);
		const isTooLong = questions.some(
			({ question, header, options }) =>
				question.length > QUESTION_MAX ||
				header.length > HEADER_MAX ||
				options.some(({ label, about }) => label.length > LABEL_MAX || about.length > QUESTION_MAX),
		);
		if (isTooLong) return undefined;
		return {
			kind: "questions",
			title: line(questions[0]?.question ?? "Claude has a question"),
			detail: "",
			questions,
		};
	}
	if (tool === "ExitPlanMode") {
		const detail = wholeOf(tool, input);
		return detail.length > DETAIL_MAX
			? undefined
			: { kind: "plan", title: "Claude has a plan ready", detail, questions: [] };
	}
	const { title, kind } = wordsOf(tool, input);
	const detail = wholeOf(tool, input);
	if (detail.length > DETAIL_MAX) return undefined;
	// Claude's own words for a command read as a sentence already.
	const isTold = tool === "Bash" && text(input.description) !== "";
	const verb = { command: "Run", read: "Read", edit: "Change", search: "Search", agent: "Start", tool: "Use" }[kind];
	return { kind: "permission", title: isTold ? title : line(`${verb} ${title}`), detail, questions: [] };
}

/** What is shown first of a call; the rest of what it was given follows, so nobody allows what they can't see. */
const SHOWN: Readonly<Record<string, (input: Input) => { readonly text: string; readonly fields: readonly string[] }>> =
	{
		Bash: (input) => ({ text: text(input.command), fields: ["command", "description"] }),
		Edit: (input) => ({
			text: `${text(input.file_path)}\n\n${marked(text(input.old_string), "-")}\n${marked(text(input.new_string), "+")}`,
			fields: ["file_path", "old_string", "new_string"],
		}),
		Write: (input) => ({
			text: `${text(input.file_path)}\n\n${marked(text(input.content), "+")}`,
			fields: ["file_path", "content"],
		}),
		// What else a plan asks for, such as commands it wants allowed, shows below it. Where it is saved says nothing.
		ExitPlanMode: (input) => ({ text: text(input.plan), fields: ["plan", "planFilePath"] }),
	};

function wholeOf(tool: string, input: Input): string {
	const shown = SHOWN[tool]?.(input) ?? { text: "", fields: [] };
	const rest = Object.fromEntries(
		Object.entries(input).filter(([name, value]) => !shown.fields.includes(name) || typeof value !== "string"),
	);
	const more = Object.keys(rest).length === 0 ? "" : JSON.stringify(rest, null, 2);
	return [shown.text, more].filter((one) => one !== "").join("\n\n");
}

/** A person's answer as Claude's hook takes it; `undefined`: declined, or nobody answered in time. */
export function decisionOf(ask: ClaudeAsk, answer: ClaudeAnswered | undefined): ClaudeDecision {
	if (answer?.allow !== true) {
		const note = answer?.note.trim() ?? "";
		return {
			behavior: "deny",
			message: note === "" ? "The user said no to this in Pi." : `The user said no: ${note}`,
		};
	}
	// Claude Code takes a yes to a plan only with the plan sent back, and else keeps its dialog open.
	if (ask.tool === "ExitPlanMode") return { behavior: "allow", input: ask.input };
	if (ask.tool !== "AskUserQuestion") return { behavior: "allow" };
	const answers = Object.fromEntries(
		questionsIn(ask.input).map(({ question }, at) => [question, answer.answers[at] ?? ""]),
	);
	return { behavior: "allow", input: { ...ask.input, answers } };
}
