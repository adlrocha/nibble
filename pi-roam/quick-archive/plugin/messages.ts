import { quickArchivePlugin } from "./plugin.ts";

/** The plugin's user-facing text. */
export const messages = quickArchivePlugin.messages({
	en: {
		archive: (name: string) => `Archive ${name}`,
	},
});
