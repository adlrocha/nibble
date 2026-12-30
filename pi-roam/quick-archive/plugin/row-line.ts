// Where a rail row's line keeps its hover controls. Pi Roam has no slot beside ⋯, so this file is the one place that
// knows the built-in row's markup. Where that markup changes, no line is found and no icon shows.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";

/** A hovered or focused workspace row: its id and its ⋯, which the icon goes before. */
export type RowLine = { readonly workspace: WorkspaceId; readonly more: Element };

/** Where ⋯ shows on hover: a phone's row keeps it always visible and has no hover controls. */
const HOVER_CONTROLS = "(hover: hover) and (width >= 48rem)";

/** The workspace row whose line `target` is in; `undefined` anywhere else. */
export function rowLineOf(target: EventTarget | null): RowLine | undefined {
	if (!(target instanceof Element) || !matchMedia(HOVER_CONTROLS).matches) return undefined;
	const line = target.closest("[data-coding-rail-scroll] :has(> [data-coding-row])");
	const workspace = line?.querySelector(":scope > [data-coding-row]")?.getAttribute("data-coding-row");
	const more = line?.querySelector("[data-coding-more]");
	// The attribute is the rail's own workspace id, which the DOM gives back as text.
	return workspace && more ? { workspace: workspace as WorkspaceId, more } : undefined;
}
