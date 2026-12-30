import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { messages } from "./messages.ts";
import { quickArchivePlugin } from "./plugin.ts";
import { QuickArchive } from "./quick-archive.tsx";

export default defineFacet((_host, self) => {
	// A section because only a section is given the rail's model. It takes no room unless an archive is refused.
	self.contribute(CodingRailSections, [
		{ slot: "body", part: quickArchivePlugin.id("rows"), order: 1, component: QuickArchive },
	]);
	self.contribute(Translations, messages.translations);
});
