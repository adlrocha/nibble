// Every user-facing string in the native Claude dashboard.
import { nibblePlugin } from "./plugin.ts";

export const messages = nibblePlugin.messages({
	en: {
		kindTitle: "Claude Code",
		conversation: "Conversation",
		terminal: "Terminal",
		newSession: "New Claude session",
		name: "Name (optional)",
		folder: "Project folder",
		prompt: "What should Claude work on?",
		start: "Start Claude session",
		starting: "Starting Claude session…",
		resume: "Send and resume",
		stop: "Stop session",
		openTerminal: "Open terminal",
		loadOlder: "Load older messages",
		noMessages: "Claude has not written any conversation messages yet.",
		activeReply: "Reply in the attached terminal while this session is active.",
		permissionReply: "Claude needs input. Answer its question or permission prompt in the terminal.",
		resumeRefusal: "Only a completed, failed or stopped session can be resumed from here.",
		emptyTranscript: "No transcript is available yet.",
		tickRead: "Read Claude sessions",
		tickWrite: "Control Claude sessions",
		working: "Working",
		blocked: "Needs input",
		done: "Ready",
		failed: "Failed",
		stopped: "Stopped",
		unknown: "Unknown",
		terminalUnavailable: "This device has no pi-env terminal daemon. Run `claude attach` in a terminal instead.",
	},
});
