// The Pull requests tile on Home: a branch on the brand's pixel grid, with how many are open once that is known.
import { homePath, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { HomeTileProps, PixelGlyph } from "@earendil-works/pi-roam/v1/web/home";
import { useEffect, useLayoutEffect, useState } from "react";
import { Pulls, PullsApp } from "./contract.ts";
import { messages } from "./messages.ts";

const BRANCH: PixelGlyph = {
	columns: 5,
	cells: [
		[0, 0, "coral"],
		[0, 4, "yellow"],
		[1, 0, "blue"],
		[1, 4, "cyan"],
		[2, 0, "blue"],
		[2, 2, "cyan"],
		[2, 3, "cyan"],
		[3, 0, "blue"],
		[3, 1, "cyan"],
		[4, 0, "coral"],
	],
};

/** Tells Home the tile before the page paints, its count when it comes, and draws nothing itself. */
export function PullsTile({ onTile }: HomeTileProps) {
	const { t } = useMessages(messages);
	const hold = useHeld(Pulls, {}, []);
	const pulls = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction();
	const [count, setCount] = useState(0);
	useEffect(() => {
		if (pulls === undefined) return;
		// Without a count (vert is missing, GitHub is out of reach) the tile still opens the app, which says why.
		void overlap((ctx) => pulls.count({}, ctx)).then((answer) => {
			if (answer.kind === "done") setCount(answer.value);
		});
	}, [pulls, overlap]);
	const title = count === 0 ? t("appTitle") : t("tileTitle", count);
	useLayoutEffect(() => {
		onTile({ title, glyph: BRANCH, path: homePath([], PullsApp) });
	}, [onTile, title]);
	return null;
}
