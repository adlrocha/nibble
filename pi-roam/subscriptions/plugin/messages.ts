import { formatNumber, formatTime } from "@earendil-works/pi-roam/v1";
import { subscriptionsPlugin } from "./plugin.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A span in its two largest units. */
function span(ms: number): string {
	if (ms < MINUTE) return "less than a minute";
	if (ms < HOUR) return `${Math.floor(ms / MINUTE)}m`;
	if (ms < DAY) return `${Math.floor(ms / HOUR)}h ${Math.floor((ms % HOUR) / MINUTE)}m`;
	return `${Math.floor(ms / DAY)}d ${Math.floor((ms % DAY) / HOUR)}h`;
}

/** The plugin's user-facing text. */
export const messages = subscriptionsPlugin.messages({
	en: {
		title: "Subscriptions",
		titleUsedUp: (count: number) => `Subscriptions · ${formatNumber(count)} used up`,
		close: "Close",
		used: (percent: number) => `${formatNumber(percent)}% used`,
		resetsIn: (ms: number) => `resets in ${span(ms)}`,
		resetsAt: (at: number) =>
			`Resets ${formatTime(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`,
		hasReset: "has reset since the last check",
		checked: (ms: number) => `Checked ${span(ms)} ago`,
		meter: (name: string, label: string) => `${name}, ${label}`,
	},
});
