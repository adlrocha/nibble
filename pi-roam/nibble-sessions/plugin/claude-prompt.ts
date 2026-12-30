// What Claude Code is given of a Pi conversation: the words of its messages, and whether they are already in Claude's own
// transcript because they were typed in its terminal.
import type { Message } from "@earendil-works/pi-roam/v1/worker";

type User = Extract<Message, { role: "user" }>;

/** Pi puts a block about who sent a message in front of it. */
const SENDER = /^<sender kind="([a-z]+)"/;

export function wordsIn({ content }: User): string {
	if (typeof content === "string") return content;
	return content.flatMap((part) => (part.type === "text" && !SENDER.test(part.text) ? [part.text] : [])).join("\n\n");
}

function isByPerson({ content }: User): boolean {
	if (typeof content === "string") return true;
	const by = content[0]?.type === "text" ? SENDER.exec(content[0].text)?.[1] : undefined;
	return by === undefined || by === "person";
}

/**
 * What Claude is told for `message`. One no person wrote says so, and is quoted: neither its words nor a leading `!` or
 * `/` can then pass for the owner's.
 */
export function toldOf(message: User): string {
	const words = wordsIn(message);
	return isByPerson(message)
		? words
		: `Written by another agent or a plugin in Pi, not by a person:\n${words.replace(/^/gm, "> ")}`;
}

/** The messages after `told` that people and agents wrote. */
export const newsIn = (messages: readonly Message[], told: number): User[] =>
	messages.filter((one): one is User => one.role === "user" && one.timestamp > told);

/**
 * `news` without what is in Claude's transcript already, `unread` there: it was typed in the terminal. Each of those
 * stands for one message, so the same words written again in Pi are news.
 */
export function untypedIn(news: readonly User[], unread: readonly string[]): User[] {
	const left = [...unread];
	return news.filter((message) => {
		const at = left.findIndex((one) => isSame(one, wordsIn(message)) || isSame(one, toldOf(message)));
		if (at >= 0) left.splice(at, 1);
		return at < 0;
	});
}

/** What was said before Claude joined a conversation, the newest `room` bytes of it: it has no session for it yet. */
export function beforeIn(messages: readonly Message[], news: readonly User[], room: number): string {
	const first = news[0];
	const said = messages.slice(0, first === undefined ? messages.length : messages.indexOf(first)).flatMap((one) => {
		if (one.role === "user") return [`User: ${toldOf(one)}`];
		if (one.role !== "assistant") return [];
		const text = one.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
		return text === "" ? [] : [`Assistant: ${text}`];
	});
	let left = room - 200;
	const from = said.findLastIndex((one) => {
		left -= Buffer.byteLength(one) + 1;
		return left < 0;
	});
	const kept = said.slice(from + 1);
	if (kept.length === 0) return "";
	const start = from < 0 ? "" : " (its start is left out)";
	return `What was said before you joined this conversation${start}:\n${kept.join("\n")}\n\n`;
}

/** A message typed in the terminal is cut there when it goes into the chat. */
export const PROMPT_MAX = 20_000;
const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/** Whether two texts are the same message, however a terminal broke its lines. */
export function isSame(a: string, b: string): boolean {
	const [one, other] = [plain(a), plain(b)];
	// One of them may be the start of the other, as it was cut.
	return (
		one === other ||
		(a.length === PROMPT_MAX && other.startsWith(one)) ||
		(b.length === PROMPT_MAX && one.startsWith(other))
	);
}
