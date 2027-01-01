import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "./messages.ts";
import { subscriptionsPlugin } from "./plugin.ts";
import { SubscriptionsButton } from "./subscriptions.tsx";

export default defineFacet((_host, self) => {
	// Right below Search, which has order 2. The phone's drawer draws the same header.
	self.contribute(CodingRailSections, [
		{ slot: "header", part: subscriptionsPlugin.id("button"), order: 3, component: SubscriptionsButton },
	]);
	self.contribute(Translations, messages.translations);
});
