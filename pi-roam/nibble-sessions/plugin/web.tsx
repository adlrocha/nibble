// Nibble on the page: Claude Code among Pi's models, and the app over nibble's session history.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, HistoryIcon, pageHold } from "@earendil-works/pi-roam/v1/web";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { messages } from "./claude-messages.ts";
import { claudePage } from "./claude-page.tsx";
import { ClaudeReadMarks } from "./claude-read.tsx";
import { nibblePlugin } from "./plugin.ts";
import { NibbleSessionsAppView } from "./recovery-app.tsx";
import { NibbleSessionsApp } from "./recovery-contract.ts";
import { NibbleSessionsTile } from "./recovery-home.tsx";

export default defineFacet((_host, self) => {
	appView(self, {
		id: NibbleSessionsApp,
		title: messages.message("appTitle"),
		icon: HistoryIcon,
		component: NibbleSessionsAppView,
	});
	claudePage(self);
	pageHold(self, ClaudeReadMarks);
	homePart(self, { slot: "tile", part: nibblePlugin.id("home-tile"), component: NibbleSessionsTile });
	self.contribute(Translations, messages.translations);
});
