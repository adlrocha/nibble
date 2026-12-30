// Nibble on Pi's server: Claude Code's sessions as chats, and nibble's searchable history.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveClaude } from "./claude-server.ts";
import { serveNibbleCatalog } from "./recovery-server.ts";

export default defineFacet((host, facet) => {
	serveClaude(host, facet);
	serveNibbleCatalog(host);
});
