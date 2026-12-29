import { unreadPlugin } from "./plugin.ts";

/** The plugin's user-facing text. */
export const messages = unreadPlugin.messages({
	en: {
		unread: "Unread",
		markUnread: "Mark unread",
		markRead: "Mark read",
		more: "More",
	},
});
