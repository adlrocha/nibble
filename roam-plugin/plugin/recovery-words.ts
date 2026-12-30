// How a session of nibble's history reads in a list: its agent, its project and when it was last used.
import type { NibbleSession, SessionAgent } from "./recovery-contract.ts";

const NAMES: Readonly<Record<SessionAgent, string>> = {
	claude: "Claude Code",
	pi: "Pi",
	omp: "omp",
	roam: "Pi Roam",
};
export const agentName = (agent: SessionAgent): string => NAMES[agent];

/** The folder's own name; a sandboxed session's folder on this machine says more than its one inside. */
export function projectOf({ hostWorkspace, workspace }: Pick<NibbleSession, "hostWorkspace" | "workspace">): string {
	const folder = (hostWorkspace ?? workspace ?? "").replace(/\/+$/, "");
	return folder.slice(folder.lastIndexOf("/") + 1);
}

/** The title without what stands for none; empty: it has none. */
export const titleOf = ({ title }: Pick<NibbleSession, "title">): string => {
	const words = title.trim();
	return words === "Untitled session" ? "" : words;
};

const dateOf = (at: string | null): Date | undefined => {
	const date = at === null ? undefined : new Date(at);
	return date === undefined || Number.isNaN(date.getTime()) ? undefined : date;
};

/** The day a session was last used, as the list's headings have it. */
export function dayOf(
	at: string | null,
	t: (key: "today" | "yesterday" | "noDate") => string,
	now = new Date(),
): string {
	const date = dateOf(at);
	if (date === undefined) return t("noDate");
	const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	if (date.toDateString() === now.toDateString()) return t("today");
	if (date.toDateString() === yesterday.toDateString()) return t("yesterday");
	const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
	return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year });
}

/** The time of day; `withDay`: where no heading says the day. */
export function clock(at: string | null, withDay: boolean, now = new Date()): string {
	const date = dateOf(at);
	if (date === undefined) return "";
	const time = { hour: "2-digit", minute: "2-digit" } as const;
	if (!withDay) return date.toLocaleTimeString(undefined, time);
	const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
	return date.toLocaleString(undefined, { day: "numeric", month: "short", year, ...time });
}
