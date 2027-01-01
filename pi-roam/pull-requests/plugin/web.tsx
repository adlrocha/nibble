// Pull requests on the page: the app and its Home tile.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, CallSplitIcon } from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { PullsAppView } from "./app.tsx";
import { PullsApp } from "./contract.ts";
import { PullsTile } from "./home-tile.tsx";
import { messages } from "./messages.ts";
import { pullsPlugin } from "./plugin.ts";
import { pullRoute } from "./route.ts";

export default defineFacet((_host, self) => {
	appView(self, {
		id: PullsApp,
		title: messages.message("appTitle"),
		icon: CallSplitIcon,
		component: PullsAppView,
		route: pullRoute,
	});
	homePart(self, { slot: "tile", part: pullsPlugin.id("home-tile"), component: PullsTile });
	self.contribute(Translations, messages.translations);
});
