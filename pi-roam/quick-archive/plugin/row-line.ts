// Where a rail row's line keeps its hover controls. Pi Roam has no slot beside ⋯, so this file is the one place that
// knows the built-in row's markup. Where that markup changes, no line is found and no icon shows.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";

/**
 * A hovered or focused workspace row: its id, its ⋯, which the icon goes before, and a key of the row itself, as one
 * session can have a row in Pinned and one in Unread.
 */
export type RowLine = { readonly workspace: WorkspaceId; readonly more: Element; readonly key: string };

const keys = new WeakMap<Element, string>();
let made = 0;

/** One key for as long as `more` lives. */
function keyOf(more: Element): string {
	const key = keys.get(more) ?? `row-${++made}`;
	keys.set(more, key);
	return key;
}

/** Where ⋯ shows on hover: a phone's row keeps it always visible and has no hover controls. */
const HOVER_CONTROLS = "(hover: hover) and (width >= 48rem)";

/** The workspace row whose line `target` is in; `undefined` anywhere else. */
export function rowLineOf(target: EventTarget | null): RowLine | undefined {
	if (!(target instanceof Element) || !matchMedia(HOVER_CONTROLS).matches) return undefined;
	const line = target.closest("[data-coding-rail-scroll] :has(> [data-coding-row])");
	const workspace = line?.querySelector(":scope > [data-coding-row]")?.getAttribute("data-coding-row");
	const more = line?.querySelector("[data-coding-more]");
	// The attribute is the rail's own workspace id, which the DOM gives back as text.
	return workspace && more ? { workspace: workspace as WorkspaceId, more, key: keyOf(more) } : undefined;
}
