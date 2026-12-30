// The page host shared by declarative Claude row actions. No visible UI or global state beyond the current page.
import type { Host, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { useHost } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";

let host: Host<PiRoamPrincipal> | undefined;

export function claudeHost(): Host<PiRoamPrincipal> | undefined {
	return host;
}

export function ClaudeActionHost() {
	const current = useHost<PiRoamPrincipal>();
	useEffect(() => {
		host = current;
		return () => {
			if (host === current) host = undefined;
		};
	}, [current]);
	return null;
}
