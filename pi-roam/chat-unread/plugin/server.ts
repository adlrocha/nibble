import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveMarks, serveSelections } from "@earendil-works/pi-roam/v1/server";
import { ManuallyUnread, UnreadSessions } from "./contract.ts";

export default defineFacet((host) => {
	serveMarks(host, [ManuallyUnread]);
	serveSelections(host, [UnreadSessions]);
});
