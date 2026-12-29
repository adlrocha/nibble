import { bool, marked } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { unreadPlugin } from "./plugin.ts";

/** Whether the reader keeps a session unread until they explicitly mark it read. */
export const ManuallyUnread = unreadPlugin.mark("manually-unread", bool(), false);

/** The reader's manually unread sessions below a rail root, newest activity first. */
export const UnreadSessions = unreadPlugin.selection("unread-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: marked(ManuallyUnread, true),
	sort: [{ by: "touchedAt", dir: "desc" }],
});
