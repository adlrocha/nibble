import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { Subscriptions } from "./contract.ts";
import { readSubscriptions } from "./records.ts";

export default defineFacet((host) => {
	host.serve(Subscriptions, () => ({ read: () => readSubscriptions() }), { admit: admitOwner });
});
