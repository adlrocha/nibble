import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { railActions, UnreadActionHost } from "./actions.ts";
import { AutoRead } from "./auto-read.tsx";
import { messages } from "./messages.ts";
import { unreadPlugin } from "./plugin.ts";
import { UnreadSection } from "./unread.tsx";

export default defineFacet((_host, self) => {
	pageHold(self, UnreadActionHost);
	pageHold(self, AutoRead);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: unreadPlugin.id("unread-section"), order: 5, component: UnreadSection },
	]);
	self.contribute(CodingRailActions, railActions);
	self.contribute(Translations, messages.translations);
});
