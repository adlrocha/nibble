import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { AppsIcon, appView } from "@earendil-works/pi-roam/v1/web";
import { HiddenApp, ListedApp, messages } from "./plugin.ts";

export default defineFacet((_host, self) => {
	appView(self, { id: ListedApp, title: messages.message("listed"), icon: AppsIcon, component: Opened });
	appView(self, {
		id: HiddenApp,
		title: messages.message("hidden"),
		icon: AppsIcon,
		component: Opened,
		listed: false,
	});
	self.contribute(Translations, messages.translations);
});

function Opened() {
	return <div data-fixture-opened="" />;
}
