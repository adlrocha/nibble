// What the page is told of the subscriptions, and the one owner-only object it asks. Data only.
import { arr, EpochMs, method, nul, num, obj, Server, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { subscriptionsPlugin } from "./plugin.ts";

/** One window of a plan: `used` is a share, 1 when all of it is gone. */
export const Limit = obj({ label: str(), used: num({ min: 0 }), resetsAt: union([EpochMs, nul()]) });
export type Limit = Static<typeof Limit>;

/** A subscription as Omarchy last saw it. `problem` is why its limits are missing or old, in Omarchy's words. */
export const Subscription = obj({
	id: str(),
	name: str(),
	plan: str(),
	limits: arr(Limit),
	problem: str(),
	checkedAt: union([EpochMs, nul()]),
});
export type Subscription = Static<typeof Subscription>;

/** The machine's subscriptions; the server admits owners only. */
export const Subscriptions = subscriptionsPlugin.remote("usage", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { read: method(obj({}), arr(Subscription)) },
});
