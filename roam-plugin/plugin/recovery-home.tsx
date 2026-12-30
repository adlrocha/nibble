// The Nibble sessions tile on Home: a clock on the brand's pixel grid, opening the history app at Global.
import { homePath, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useLayoutEffect } from "react";
import { messages } from "./claude-messages.ts";
import { NibbleSessionsApp } from "./recovery-contract.ts";

const CLOCK: PixelGlyph = {
	columns: 5,
	cells: [
		[1, 0, "blue"],
		[2, 0, "blue"],
		[3, 0, "blue"],
		[0, 1, "blue"],
		[1, 1, "cyan"],
		[2, 1, "cyan"],
		[3, 1, "cyan"],
		[4, 1, "blue"],
		[0, 2, "blue"],
		[2, 2, "cyan"],
		[4, 2, "blue"],
		[0, 3, "blue"],
		[2, 3, "cyan"],
		[3, 3, "cyan"],
		[4, 3, "blue"],
		[1, 4, "coral"],
		[2, 4, "coral"],
		[3, 4, "coral"],
	],
};

/** Tells Home the tile before the page paints, and draws nothing itself. */
export function NibbleSessionsTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const title = t("appTitle");
	useLayoutEffect(() => {
		onTile({ title, glyph: CLOCK, path: homePath([], NibbleSessionsApp) });
	}, [onTile, title]);
	return null;
}
