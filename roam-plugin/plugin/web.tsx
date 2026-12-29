// Pi Roam's native Claude dashboard on the page. The existing worker facet remains a one-way copier into nibble.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SmartToyIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { CLAUDE_ROWS } from "./claude-coding.tsx";
import { ClaudeSessionKind } from "./claude-contract.ts";
import { CONVERSATION_VIEW } from "./claude-conversation.tsx";
import { messages } from "./claude-messages.ts";
import { NEW_CLAUDE_SECTION } from "./claude-new-session.tsx";
import { TERMINAL_VIEW } from "./claude-terminal-view.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, ClaudeSessionKind, {
		title: messages.message("kindTitle"),
		icon: SmartToyIcon,
		views: [CONVERSATION_VIEW, TERMINAL_VIEW],
		face: { share: false, manage: [] },
	});
	self.contribute(CodingRailSections, [NEW_CLAUDE_SECTION]);
	self.contribute(CodingRailRows, [CLAUDE_ROWS]);
	self.contribute(Translations, messages.translations);
});
