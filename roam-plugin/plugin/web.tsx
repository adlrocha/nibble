// Pi Roam's native Claude dashboard on the page. The existing worker facet remains a one-way copier into nibble.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, HistoryIcon, SmartToyIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailActions, CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { homePart } from "@earendil-works/pi-roam/v1/web/home";
import { CLAUDE_ARCHIVE_SECTION } from "./claude-archive.tsx";
import { CLAUDE_ROWS } from "./claude-coding.tsx";
import { ClaudeSessionKind } from "./claude-contract.ts";
import { CONVERSATION_VIEW } from "./claude-conversation.tsx";
import { messages } from "./claude-messages.ts";
import { NEW_CLAUDE_SECTION } from "./claude-new-session.tsx";
import { TERMINAL_VIEW } from "./claude-terminal-view.tsx";
import { CLAUDE_UNREAD_SECTION, MARK_CLAUDE_READ, MARK_CLAUDE_UNREAD } from "./claude-unread.tsx";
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
	thingPage(self, ClaudeSessionKind, {
		title: messages.message("kindTitle"),
		icon: SmartToyIcon,
		views: [CONVERSATION_VIEW, TERMINAL_VIEW],
		face: { share: false, manage: [] },
	});
	self.contribute(CodingRailSections, [NEW_CLAUDE_SECTION, CLAUDE_UNREAD_SECTION, CLAUDE_ARCHIVE_SECTION]);
	self.contribute(CodingRailRows, [CLAUDE_ROWS]);
	self.contribute(CodingRailActions, [MARK_CLAUDE_UNREAD, MARK_CLAUDE_READ]);
	homePart(self, { slot: "tile", part: nibblePlugin.id("home-tile"), component: NibbleSessionsTile });
	self.contribute(Translations, messages.translations);
});
