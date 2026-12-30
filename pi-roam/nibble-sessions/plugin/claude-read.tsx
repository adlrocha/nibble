// A chat brought in from a terminal starts as read up to then, so Pi shows Claude's later answers in it as unread, also
// when nobody ever opened it here.
import { isChordError, MyMarks, reportError } from "@earendil-works/pi-roam/v1";
import { ReadAt } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { ClaudeNewChats } from "./claude-contract.ts";

const READ = ["chats"] as const;
const NO_READ = [] as const;

export function ClaudeReadMarks() {
	const fresh = useHeld(ClaudeNewChats, {}, READ);
	const hold = useHeld(MyMarks, {}, NO_READ);
	const held = fresh.kind === "ready" ? fresh.held.plain : undefined;
	const marks = hold.kind === "ready" ? hold.held.plain : undefined;
	const next = fresh.kind === "ready" ? fresh.held.data.chats[0] : undefined;
	const { run, error } = useAction(marks);
	useEffect(() => {
		if (held === undefined || marks === undefined || next === undefined) return;
		const { workspace, at } = next;
		void run(async (ctx) => {
			try {
				await marks.set({ workspace, row: workspace, mark: ReadAt.name, value: at }, ctx);
			} catch (failure) {
				// It was opened meanwhile, which read further. Or it is deleted: nothing is left to mark.
				if (!isChordError(failure, "invalid") && !isChordError(failure, "gone")) throw failure;
			}
			await held.marked({ workspace }, ctx);
		});
	}, [held, marks, next, run]);
	useEffect(() => {
		if (error !== undefined) reportError("nibble: a chat's first read mark could not be set", new Error(error));
	}, [error]);
	return null;
}
