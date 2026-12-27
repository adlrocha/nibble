// The maker of the link-inbox plugin's names: each is `adlrocha.link-inbox.<short>`. Imports nothing of the
// plugin's, so every file declaring a name imports it without a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the plugin's names. */
export const linkInboxPlugin = plugin("adlrocha.link-inbox");
