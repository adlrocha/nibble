// The app's piece of the address: nothing (the open inbox), `archived`, or `link/<id>` (one link's detail).

import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import type { LinkId } from "./contract.ts";

/** What the app shows. */
export type AppMode =
	| { readonly kind: "inbox" }
	| { readonly kind: "archived" }
	| { readonly kind: "link"; readonly link: LinkId };

export const appRoute: RouteShape<AppMode> = {
	parse: (segments) => {
		if (segments.length === 0) return { value: { kind: "inbox" }, inner: [] };
		if (segments.length === 1 && segments[0] === "archived") return { value: { kind: "archived" }, inner: [] };
		if (segments.length === 2 && segments[0] === "link" && segments[1] !== undefined)
			return { value: { kind: "link", link: segments[1] as LinkId }, inner: [] };
		return undefined;
	},
	format: (mode) => (mode.kind === "inbox" ? [] : mode.kind === "archived" ? ["archived"] : ["link", mode.link]),
};
