// The link-inbox plugin's web facet: the app (its own piece of the address), the link kind's view and rail action,
// the settings kind's Settings part, and the Home tile.

import { defineFacet, type Host, type PiRoamPrincipal, Translations } from "@earendil-works/pi-roam/v1";
import {
	ArchiveIcon,
	appView,
	InboxIcon,
	pageHold,
	type ThingViewProps,
	thingPage,
	useHost,
} from "@earendil-works/pi-roam/v1/web";
import { type CodingRailRow, CodingRailRows } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { useEffect } from "react";
import { InboxApp } from "./app.tsx";
import { InboxSettingsKind, type LinkId, LinkInboxApp, LinkKind, LinkView } from "./contract.ts";
import { DetailBody } from "./detail.tsx";
import { InboxTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { linkInboxPlugin } from "./plugin.ts";
import { appRoute } from "./route.ts";
import { InboxSettingsPart, SETTINGS_READ } from "./settings.tsx";

// Rail actions are declarations, not components. The page hold gives their calls this page's host and principal.
let actionHost: Host<PiRoamPrincipal> | undefined;

export default defineFacet((_host, self) => {
	pageHold(self, LinkRailActionHost);
	appView(self, {
		id: LinkInboxApp,
		title: messages.message("appTitle"),
		icon: InboxIcon,
		component: InboxApp,
		route: appRoute,
	});
	thingPage(self, LinkKind, {
		title: messages.message("kindTitle"),
		icon: InboxIcon,
		views: [
			{
				id: LinkView,
				title: messages.message("view"),
				area: "main",
				component: LinkScreen,
				read: ["link"],
			},
		],
	});
	self.contribute(CodingRailRows, [linkRailRow]);
	thingPage(self, InboxSettingsKind, {
		title: messages.message("settingsTitle"),
		icon: InboxIcon,
		views: [],
		configuration: true,
		settings: { component: InboxSettingsPart, read: SETTINGS_READ },
	});
	homePart(self, { slot: "tile", part: linkInboxPlugin.id("tile"), component: InboxTile });
	self.contribute(Translations, messages.translations);
});

/** Holds the page host for the rail action, and releases it before this page facet unloads. */
function LinkRailActionHost() {
	const host = useHost<PiRoamPrincipal>();
	useEffect(() => {
		actionHost = host;
		return () => {
			if (actionHost === host) actionHost = undefined;
		};
	}, [host]);
	return null;
}

/** A saved link's rail row: Archive keeps the thing and moves it to the inbox's Archived tab. */
const linkRailRow: CodingRailRow = {
	kind: LinkKind.name,
	actions: [
		{
			id: linkInboxPlugin.id("archive"),
			title: messages.message("archive"),
			order: 80,
			icon: ArchiveIcon,
			run: async (row, ctx) => {
				const host = actionHost;
				if (row.kind !== "thing") return;
				if (host === undefined) throw new Error("The page is still loading. Try again.");
				await host.root(async (ctx) => {
					const link = await ctx.get(LinkKind.contract, {
						workspace: row.workspace,
						thing: row.thing as LinkId,
					});
					const setArchived = link.setArchived;
					if (setArchived === undefined) throw new Error("Archiving this link needs Write access.");
					await setArchived({ archived: 1 }, ctx);
				}, ctx);
			},
		},
	],
};

/** A link's own view (opened as a thing, outside the app): the same detail body. */
function LinkScreen({ held }: ThingViewProps<typeof LinkKind, readonly ["link"]>) {
	return <DetailBody held={held} />;
}
