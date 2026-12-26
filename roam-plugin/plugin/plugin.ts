// Only this folder is installed. The dev package stays one level up, because Pi Roam's plugin builder refuses its own
// contracts when they resolve inside the plugin's folder.
// Makes the names this plugin owns.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The nibble sessions plugin. */
export const nibblePlugin = plugin("nibble.sessions");
