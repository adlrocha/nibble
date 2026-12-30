// Where Claude Code may work. It starts no background session in a folder nobody trusted, and never in the home folder,
// which is where Pi starts new chats. The chat then asks for another folder, moves there and goes on.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, relative } from "node:path";
import { uuidv7 } from "@earendil-works/pi-roam/v1";
import type { ClaudeCall } from "./claude-answer.ts";
import type { NativeSession } from "./claude-cli.ts";
import { type ClaudeAsked, LABEL_MAX } from "./claude-contract.ts";

/** The step that asks for a folder. It is the plugin's own: Claude has no tool of this name. */
export const FOLDER_STEP = "nibble__folder";
const CHOICES = 5;

/** Claude Code refuses to start where it is. */
export class FolderRefused extends Error {}
/** What `claude --bg` says first then; what follows depends on the folder. */
export const isRefusal = (said: string): boolean => said.startsWith("Workspace not trusted.");

const isIn = (path: string, folder: string): boolean => {
	const way = relative(folder, path);
	return way !== ".." && !way.startsWith("../") && !isAbsolute(way);
};

/** A path as people write it. */
export function shortPath(path: string, home = homedir()): string {
	if (path === home) return "~";
	return isIn(path, home) ? `~/${relative(home, path)}` : path;
}

/** What a person wrote or picked, as a full path; `undefined`: it isn't one. */
export function fullPath(written: string, home = homedir()): string | undefined {
	const words = written.trim();
	const path = words === "~" || words.startsWith("~/") ? join(home, words.slice(1)) : words;
	if (!isAbsolute(path)) return undefined;
	const plain = normalize(path);
	return plain.length > 1 && plain.endsWith("/") ? plain.slice(0, -1) : plain;
}

export const isFolder = async (path: string): Promise<boolean> =>
	(await stat(path).catch(() => undefined))?.isDirectory() === true;

/** The folders Claude worked in, the newest first. */
export async function foldersIn(roster: readonly NativeSession[], refused: string): Promise<string[]> {
	const all = [...roster].sort((a, b) => b.startedAt - a.startedAt).map(({ cwd }) => cwd);
	const found: string[] = [];
	for (const cwd of new Set(all)) {
		if (found.length === CHOICES) break;
		if (cwd !== refused && cwd !== homedir() && shortPath(cwd).length <= LABEL_MAX && (await isFolder(cwd)))
			found.push(cwd);
	}
	return found;
}

/** The step that asks, for a chat Claude refused to start. */
export const folderStep = (): ClaudeCall => ({ id: uuidv7(), name: FOLDER_STEP, input: undefined });

/** Why another folder is needed. */
export const whyNot = (folder: string): string =>
	folder === homedir()
		? "Claude Code can't start in your home folder."
		: `Claude Code doesn't trust ${shortPath(folder)} yet. To use it, open \`claude\` in ${shortPath(folder)} once and accept its question.`;

/** What a person is asked; `why`: Claude can't work where the chat is, or the last answer was of no use. */
export function folderAsked(why: string, folders: readonly string[]): ClaudeAsked {
	// The card shows its title alone where there is one question.
	const title = `${why.slice(0, 340)} Where should it work?`;
	return {
		kind: "questions",
		title,
		detail: "",
		questions: [
			{
				question: title,
				header: "Folder",
				many: false,
				options: folders.map((path) => ({ label: shortPath(path), about: "" })),
			},
		],
	};
}
