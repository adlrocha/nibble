import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "./messages.ts";
import { shortcutsPlugin } from "./plugin.ts";
import { AppShortcuts } from "./shortcuts.tsx";

export default defineFacet((_host, self) => {
	// Above every other section: Unread is 5 and Pinned 10.
	self.contribute(CodingRailSections, [
		{ slot: "body", part: shortcutsPlugin.id("apps"), order: 0, component: AppShortcuts },
	]);
	self.contribute(Translations, messages.translations);
});
