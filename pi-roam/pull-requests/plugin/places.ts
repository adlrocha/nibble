// Where comments stand on a diff: the lines they were written on are found again by their text, so a push that moves
// them keeps the comment beside them.
import { type CodeRef, type Comment, type Hunk, type PullFile, QUOTE_TEXT_MAX, type Side } from "./contract.ts";

/** A line as the page draws it: a hunk's head, or a line of it; `hunk` from 0. */
export type Row =
	| { readonly kind: "head"; readonly hunk: number; readonly text: string }
	| {
			readonly kind: "context" | "added" | "removed";
			readonly hunk: number;
			readonly old: number | null;
			readonly new: number | null;
			readonly text: string;
	  };

/** Lines `from` to `to` of `side`, both included. */
export type Lines = { readonly side: Side; readonly from: number; readonly to: number };

/** Whether a comment is on the whole pull request. */
export const isWhole = ({ path }: Pick<Comment, "path">): boolean => path === "";

/** Words for the code a point is about: its file, and for a hunk its first new line and what it is in. */
export function placeWords({ path, label }: CodeRef): string {
	const hunk = /^@@ -\S+ \+(\d+)\S* @@ ?(.*)$/.exec(label);
	if (hunk === null) return label === "" ? path : label;
	const [, line, within] = hunk;
	return `${path}:${line} ${within}`.trim();
}

/** Where a comment on the whole pull request stands: nowhere in its files. */
export function wholePull(headSha: string): Pick<Comment, "path" | "side" | "line" | "endLine" | "quote" | "headSha"> {
	return { path: "", side: "new", line: 1, endLine: 1, quote: [], headSha };
}

/** Each file's comments by its path, also those written before it was renamed, and the ones on files no longer there. */
export function commentsOf(
	files: readonly Pick<PullFile, "path" | "oldPath">[],
	comments: readonly Comment[],
): { readonly byFile: ReadonlyMap<string, readonly Comment[]>; readonly gone: readonly Comment[] } {
	const now = new Map(files.flatMap(({ path, oldPath }) => (oldPath === null ? [] : [[oldPath, path] as const])));
	// Last, as another file may have taken a renamed one's name.
	for (const { path } of files) now.set(path, path);
	const byFile = Map.groupBy(
		comments.filter(({ path }) => now.has(path)),
		({ path }) => now.get(path) ?? path,
	);
	return { byFile, gone: comments.filter(({ path }) => !now.has(path)) };
}

/** The rows of a file's hunks. */
export function rowsOf(hunks: readonly Hunk[]): Row[] {
	return hunks.flatMap((hunk, at): Row[] => [
		{ kind: "head", hunk: at, text: hunk.header },
		...hunk.lines.map((line): Row => ({ ...line, hunk: at })),
	]);
}

/** The rows that show `side`, in order, with the row's index and as much of its text as a comment keeps. */
function sideRows(rows: readonly Row[], side: Side) {
	return rows.flatMap((row, index) => {
		if (row.kind === "head") return [];
		const number = row[side];
		return number === null ? [] : [{ index, number, text: row.text.slice(0, QUOTE_TEXT_MAX), hunk: row.hunk }];
	});
}

/** The text of `lines`, as far as the diff shows them and a comment keeps it. */
export function quoteOf(rows: readonly Row[], lines: Lines): string[] {
	return sideRows(rows, lines.side)
		.filter(({ number }) => number >= lines.from && number <= lines.to)
		.map(({ text }) => text);
}

/** `lines` stretched to `number`, when the diff shows every line between within one hunk; else the one line. */
export function stretched(rows: readonly Row[], lines: Lines, number: number, max: number): Lines {
	const from = Math.min(lines.from, number);
	const to = Math.max(lines.to, number);
	const taken = sideRows(rows, lines.side).filter((row) => row.number >= from && row.number <= to);
	const whole =
		taken.length === to - from + 1 && taken.length <= max && taken.every(({ hunk }) => hunk === taken[0]?.hunk);
	return whole ? { side: lines.side, from, to } : { side: lines.side, from: number, to: number };
}

/** The row under which `comment` stands: its text's last line, nearest where it was; nothing once the text is gone. */
export function placeOf(rows: readonly Row[], comment: Pick<Comment, "side" | "line" | "quote">): number | undefined {
	const side = sideRows(rows, comment.side);
	let best: { readonly index: number; readonly away: number } | undefined;
	for (let at = 0; at + comment.quote.length <= side.length; at++) {
		const first = side[at]!;
		const last = side[at + comment.quote.length - 1]!;
		const matches = comment.quote.every(
			(text, offset) => side[at + offset]!.text === text && side[at + offset]!.number === first.number + offset,
		);
		const away = Math.abs(first.number - comment.line);
		if (matches && (best === undefined || away < best.away)) best = { index: last.index, away };
	}
	return best?.index;
}
