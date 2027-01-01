// One file's diff: its lines with both numbers, colored where they show. A line number is a button: it takes the line
// for a comment, and Shift takes the lines up to it. Comments stand under the line they are on.
import type { CodeToken } from "@earendil-works/elanor-react";
import { CodeLines, codeLanguage, type ShownLines, useCodeColors, useMessages } from "@earendil-works/pi-roam/v1/web";
import { memo, type ReactNode, useCallback, useMemo, useState } from "react";
import styles from "./app.module.css";
import { QUOTE_LINES_MAX, type Side } from "./contract.ts";
import { messages } from "./messages.ts";
import { type Lines, type Row, stretched } from "./places.ts";

const SIGNS = { context: " ", added: "+", removed: "-" } as const;
/** No colors for `CodeLines` itself: the rows draw their own from each side's. */
const NO_COLORS = { from: 0, lines: [] };

export type DiffProps = {
	readonly path: string;
	readonly rows: readonly Row[];
	readonly selection: Lines | undefined;
	readonly onSelect: (lines: Lines) => void;
	/** What shows under a row, by its index. */
	readonly under: ReadonlyMap<number, ReactNode>;
};

/** A side's text, and for each row its line in it. */
function sideOf(rows: readonly Row[], side: Side) {
	const lines: string[] = [];
	const at = rows.map((row) => {
		if (row.kind === "head" || row[side] === null) return undefined;
		lines.push(row.text);
		return lines.length - 1;
	});
	return { code: lines.join("\n"), at };
}

/** The lines of a side that rows `shown` hold. */
function shownOf(at: readonly (number | undefined)[], shown: ShownLines | undefined): ShownLines | undefined {
	if (shown === undefined) return undefined;
	const lines = at.slice(shown.from, shown.to).filter((line) => line !== undefined);
	const first = lines[0];
	const last = lines.at(-1);
	return first === undefined || last === undefined ? { from: 0, to: 0 } : { from: first, to: last + 1 };
}

export const Diff = memo(function Diff({ path, rows, selection, onSelect, under }: DiffProps) {
	const language = codeLanguage(path);
	const before = useMemo(() => sideOf(rows, "old"), [rows]);
	const after = useMemo(() => sideOf(rows, "new"), [rows]);
	const [shown, setShown] = useState<ShownLines>();
	const beforeColors = useCodeColors(before.code, language, shownOf(before.at, shown));
	const afterColors = useCodeColors(after.code, language, shownOf(after.at, shown));
	// `CodeLines` draws by index: one entry per row, whose text is ours to draw.
	const blanks = useMemo(() => new Array<string>(rows.length).fill(""), [rows]);
	const take = useCallback(
		(side: Side, number: number, extend: boolean) =>
			onSelect(
				extend && selection?.side === side
					? stretched(rows, selection, number, QUOTE_LINES_MAX)
					: { side, from: number, to: number },
			),
		[onSelect, rows, selection],
	);
	const line = useCallback(
		(index: number) => {
			const row = rows[index]!;
			if (row.kind === "head")
				return (
					<div className={styles.hunk} data-hunk={row.hunk}>
						{row.text}
					</div>
				);
			const isOld = row.kind === "removed";
			const colors = isOld ? beforeColors : afterColors;
			const at = (isOld ? before : after).at[index];
			const number = selection === undefined ? null : row[selection.side];
			const isTaken =
				selection !== undefined && number !== null && number >= selection.from && number <= selection.to;
			return (
				<>
					<div className={styles.row} data-change={row.kind} data-taken={isTaken || undefined}>
						<LineNumber number={row.old} onTake={take} side="old" />
						<LineNumber number={row.new} onTake={take} side="new" />
						<span aria-hidden="true" className={styles.sign}>
							{SIGNS[row.kind]}
						</span>
						<Code text={row.text} tokens={at === undefined ? undefined : colors.lines[at - colors.from]} />
					</div>
					{under.has(index) && <div className={styles.under}>{under.get(index)}</div>}
				</>
			);
		},
		[after, afterColors, before, beforeColors, rows, selection, take, under],
	);
	return (
		<div className={styles.diff} data-selectable="">
			<CodeLines colors={NO_COLORS} line={line} lines={blanks} onShown={setShown} />
		</div>
	);
});

type LineNumberProps = {
	readonly number: number | null;
	readonly side: Side;
	readonly onTake: (side: Side, number: number, extend: boolean) => void;
};

function LineNumber({ number, side, onTake }: LineNumberProps) {
	const { t } = useMessages(messages);
	if (number === null) return <span aria-hidden="true" className={styles.number} />;
	return (
		<button
			aria-label={t("commentOn", number)}
			className={styles.number}
			data-line={`${side}:${number}`}
			onClick={(event) => onTake(side, number, event.shiftKey)}
			type="button"
		>
			{number}
		</button>
	);
}

/** A line's text, in its colors once they came. */
function Code({ text, tokens }: { readonly text: string; readonly tokens: readonly CodeToken[] | undefined }) {
	if (tokens === undefined) return <span className={styles.code}>{text}</span>;
	let from = 0;
	return (
		<span className={styles.code}>
			{tokens.map((token) => {
				const at = from;
				from += token.content.length;
				return (
					<span key={at} style={token.color === undefined ? undefined : { color: token.color }}>
						{token.content}
					</span>
				);
			})}
		</span>
	);
}
