import { anyOf, bool, marked, unread } from "@earendil-works/pi-roam/v1";
import { ReadAt, SessionSummary, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { unreadPlugin } from "./plugin.ts";

/** Whether the reader keeps a session unread until they open it or explicitly mark it read. */
export const ManuallyUnread = unreadPlugin.mark("manually-unread", bool(), false);

/** Every automatic or manually unread session below a rail root, newest activity first. */
export const UnreadSessions = unreadPlugin.selection("unread-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: anyOf(marked(ManuallyUnread, true), unread(ReadAt, SessionSummary.field("answeredAt"))),
	sort: [{ by: "touchedAt", dir: "desc" }],
});
