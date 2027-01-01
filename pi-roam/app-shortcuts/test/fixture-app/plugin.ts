import { plugin } from "@earendil-works/pi-roam/v1";

const fixturePlugin = plugin("nibble.fixture");

export const ListedApp = fixturePlugin.app("listed");
export const HiddenApp = fixturePlugin.app("hidden");
export const messages = fixturePlugin.messages({ en: { listed: "Listed app", hidden: "Hidden app" } });
