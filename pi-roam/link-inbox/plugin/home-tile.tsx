// The Link inbox tile on Home: a small inbox glyph on the brand's pixel grid, opening the app at Global.

import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { LinkInboxApp } from "./contract.ts";
import { messages } from "./messages.ts";

/** A tray with a link dropping in, five rows on the brand's pixel grid. */
const TRAY: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 2, "blue"],
		[1, 2, "blue"],
		[2, 1, "cyan"],
		[2, 2, "blue"],
		[2, 3, "cyan"],
		[3, 0, "coral"],
		[3, 4, "coral"],
		[4, 0, "coral"],
		[4, 1, "coral"],
		[4, 2, "coral"],
		[4, 3, "coral"],
		[4, 4, "coral"],
	],
};

/** Tells Home the tile before the page paints, and draws nothing itself. */
export function InboxTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("appTitle");
	useLayoutEffect(() => {
		onTile({ title, glyph: TRAY, path: homePath([], LinkInboxApp) });
	}, [onTile, title]);
	return null;
}
