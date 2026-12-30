// An Archive icon beside ⋯ on the session row under the pointer or the keyboard's focus. It runs the row menu's own
// Archive item, so who may archive and what happens to an open session stay Pi Roam's rules.
import { IconButton } from "@earendil-works/elanor-react";
import { NO_TIME, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { type Action, ArchiveIcon, ErrorLine, useAction, useLocate, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { LevelAnswer, RailMenus, RailModel, RailRow } from "@earendil-works/pi-roam/v1/web/coding";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { messages } from "./messages.ts";
import { type RowLine, rowLineOf } from "./row-line.ts";

/** The built-in menu's Archive item. */
const ARCHIVE_ITEM = "pi.coding.archive";
const LOADING = { kind: "loading" } as const satisfies LevelAnswer<never>;

/** The icon on the hovered row and on the focused one, and the words of an archive that was refused. */
export function QuickArchive({ model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const hovered = useRowLine("pointerover");
	const focused = useRowLine("focusin");
	// Kept here, as a row can go while its call is out.
	const action = useAction();
	const lines = [hovered, focused?.more === hovered?.more ? undefined : focused];
	return (
		<>
			{lines.map((line) =>
				line === undefined ? null : <RowArchive action={action} key={line.key} line={line} menus={model.menus} />,
			)}
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
		</>
	);
}

/** The row the last `event` in the rail was on. */
function useRowLine(event: "pointerover" | "focusin"): RowLine | undefined {
	const [line, setLine] = useState<RowLine>();
	useEffect(() => {
		const onEvent = ({ target }: Event) => {
			const next = rowLineOf(target);
			setLine((last) => (last?.more === next?.more ? last : next));
		};
		document.addEventListener(event, onEvent);
		return () => document.removeEventListener(event, onEvent);
	}, [event]);
	return line;
}

/** The icon in `line`, once its row is known to be a session whose menu offers Archive. */
function RowArchive({
	line,
	menus,
	action,
}: {
	readonly line: RowLine;
	readonly menus: RailMenus;
	readonly action: Action;
}) {
	const { t } = useMessages(messages);
	const row = useSessionRow(line.workspace);
	const levels = row === undefined ? undefined : menus.levelsOf(row);
	const own = menus.source.useFacts(levels?.own);
	const parent = menus.source.useFacts(levels?.parent);
	const menu = row === undefined ? undefined : menus.menu(row, { own, parent, sessions: LOADING });
	const archive = menu?.kind === "ready" ? menu.end.find((item) => item.id === ARCHIVE_ITEM) : undefined;
	const place = usePlaceBefore(line.more);
	const offered = row !== undefined && archive?.kind === "run" ? { name: row.name, run: archive.run } : undefined;
	// An archived session is refused before its row goes. The icon stays until then, so the row leaves with the focus in
	// it and the rail hands that on to the next row.
	const [pressed, setPressed] = useState<typeof offered>();
	const shown = pressed ?? offered;
	if (shown === undefined || place === undefined) return null;
	const label = t("archive", shown.name);
	const press = async () => {
		if (action.pending || pressed !== undefined) return;
		setPressed(shown);
		const result = await action.run(shown.run);
		if (result.kind !== "done") setPressed(undefined);
	};
	return createPortal(
		<IconButton
			// Not `disabled`, which would drop the keyboard's focus.
			aria-disabled={action.pending || undefined}
			aria-label={label}
			data-nibble-quick-archive={line.workspace}
			density="compact"
			hierarchy="tertiary"
			onClick={() => void press()}
			title={label}
		>
			<ArchiveIcon />
		</IconButton>,
		place,
	);
}

/** An element of our own right before `more`, so Tab reaches the icon and ⋯ in the order they are drawn. */
function usePlaceBefore(more: Element): Element | undefined {
	const [place, setPlace] = useState<Element>();
	useLayoutEffect(() => {
		const made = document.createElement("span");
		made.style.display = "contents";
		more.before(made);
		setPlace(made);
		return () => made.remove();
	}, [more]);
	return place;
}

/** Workspace `workspace` as the rail row its menu is made from; `undefined` until it is known to be a session. */
function useSessionRow(workspace: WorkspaceId): (RailRow & { readonly kind: "workspace" }) | undefined {
	const located = useLocate(useMemo(() => ({ kind: "workspace", workspace }) as const, [workspace]));
	return useMemo(() => {
		const last = located.kind === "ready" ? located.path.at(-1) : undefined;
		if (located.kind !== "ready" || last?.kind !== SessionWorkspace.name || !last.present) return undefined;
		return {
			kind: "workspace",
			workspace,
			workspaceKind: last.kind,
			name: last.name,
			path: located.path.map((row) => row.workspace),
			presence: { kind: "present", touchedAt: NO_TIME, attention: "none", summary: null, marks: {} },
			access: undefined,
		};
	}, [located, workspace]);
}
