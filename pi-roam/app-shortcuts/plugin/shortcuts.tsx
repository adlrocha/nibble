// A link to each app Pi Roam lists, so an app added later gets its shortcut without a change here.
import { SideNavigation } from "@earendil-works/elanor-react";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import { Apps, homePath, useLinkHref, useMessages, useMessageText, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { useId } from "react";
import { messages } from "./messages.ts";

/** The listed apps, Coding first and marked as the current one. Home is left out: the Pi mark below the rail opens it. */
export function AppShortcuts() {
	const { t } = useMessages(messages);
	const text = useMessageText();
	const href = useLinkHref();
	const label = useId();
	const registered = [...(useRegistry(Apps)?.byId.values() ?? [])].map(({ value }) => value);
	const listed = registered.filter((app) => app.listed && app.id !== HomeApp);
	const apps = [...listed.filter((app) => app.id === CodingApp), ...listed.filter((app) => app.id !== CodingApp)];
	return (
		<SideNavigation.Root aria-labelledby={label} data-nibble-shortcuts="">
			<SideNavigation.Group aria-labelledby={label} role="group">
				<SideNavigation.GroupLabel id={label}>{t("apps")}</SideNavigation.GroupLabel>
				<SideNavigation.List>
					{apps.map(({ id, title, icon: Icon }) => (
						<SideNavigation.Item key={id}>
							<SideNavigation.Link
								active={id === CodingApp}
								data-nibble-shortcut={id}
								href={href(homePath([], id))}
								iconStart={<Icon />}
							>
								{text(title)}
							</SideNavigation.Link>
						</SideNavigation.Item>
					))}
				</SideNavigation.List>
			</SideNavigation.Group>
		</SideNavigation.Root>
	);
}
