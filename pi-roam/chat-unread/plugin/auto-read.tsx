// Opening a session clears its manual unread mark, just as the transcript advances the ordinary read mark.
import { MyMarks, reportError, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useHeld, usePageView } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { ManuallyUnread } from "./contract.ts";

/** The session at the address currently shown, including read-only session views. */
function useOpenedSession(): SessionId | undefined {
	const page = usePageView();
	if (page.kind !== "app" && page.kind !== "target") return undefined;
	const last = page.path.at(-1);
	return last?.kind === SessionWorkspace.name ? sessionOf(last.workspace) : undefined;
}

/** Clears the reader's manual mark once per opened session; writing the fallback is idempotent. */
export function AutoRead() {
	const session = useOpenedSession();
	const hold = useHeld(MyMarks, {}, NO_READ);
	const marks = hold.kind === "ready" ? hold.held.plain : undefined;
	const action = useAction(marks);
	useEffect(() => {
		if (session === undefined || marks === undefined) return;
		void action.run((ctx) =>
			marks.set({ workspace: session, row: session, mark: ManuallyUnread.name, value: false }, ctx),
		);
	}, [action.run, marks, session]);
	useEffect(() => {
		if (action.error !== undefined)
			reportError("nibble.unread: could not mark the opened chat read", new Error(action.error));
	}, [action.error]);
	return null;
}

const NO_READ = [] as const;
