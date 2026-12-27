// The link-inbox plugin's web facet: the app (its own piece of the address), the link kind's view, the settings
// kind's Settings part, and the Home tile.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, InboxIcon, type ThingViewProps, thingPage } from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { InboxApp } from "./app.tsx";
import { InboxSettingsKind, LinkInboxApp, LinkKind, LinkView } from "./contract.ts";
import { DetailBody } from "./detail.tsx";
import { InboxTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { linkInboxPlugin } from "./plugin.ts";
import { appRoute } from "./route.ts";
import { InboxSettingsPart, SETTINGS_READ } from "./settings.tsx";

export default defineFacet((_host, self) => {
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

/** A link's own view (opened as a thing, outside the app): the same detail body. */
function LinkScreen({ held }: ThingViewProps<typeof LinkKind, readonly ["link"]>) {
	return <DetailBody held={held} />;
}
