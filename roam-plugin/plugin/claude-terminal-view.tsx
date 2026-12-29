// The official Claude TUI in a browser terminal. Each connection gets a fresh single-use URL; transient disconnects
// recreate only the attach client, never the native session.
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { ThingViewProps } from "@earendil-works/pi-roam/v1/web";
import { ErrorLine, useAction } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef } from "react";
import { type ClaudeSessionKind, ClaudeTerminalView } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";
import { finalTerminalClose, terminalRetryDelay } from "./claude-terminal-utils.ts";
import styles from "./claude-view.module.css";

export function ClaudeTerminal({ held }: ThingViewProps<typeof ClaudeSessionKind, ["record"]>) {
	const host = useRef<HTMLDivElement>(null);
	const attach = held.can.write?.attach;
	const action = useAction(held);
	const run = action.run;

	useEffect(() => {
		if (host.current === null || attach === undefined) return;
		const parent = host.current;
		const term = new Terminal({ allowProposedApi: true, convertEol: false, scrollback: 5000 });
		const fit = new FitAddon();
		term.loadAddon(fit);
		term.open(parent);
		fit.fit();
		let socket: WebSocket | undefined;
		let disposed = false;
		let retry: ReturnType<typeof setTimeout> | undefined;
		let stable: ReturnType<typeof setTimeout> | undefined;
		let failures = 0;
		const schedule = () => {
			if (disposed) return;
			retry = setTimeout(() => void connect(), terminalRetryDelay(failures++));
		};
		const resize = () => {
			fit.fit();
			if (socket?.readyState === WebSocket.OPEN) {
				socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
			}
		};
		const observer = new ResizeObserver(resize);
		observer.observe(parent);
		term.onData((text) => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(text));
		});
		term.onBinary((text) => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(Uint8Array.from(text, (char) => char.charCodeAt(0)));
		});
		const connect = async () => {
			if (disposed) return;
			const answer = await run((ctx) => attach({}, ctx));
			if (answer.kind !== "done") {
				schedule();
				return;
			}
			if (disposed) return;
			const url = new URL(answer.value.url, window.location.href);
			url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
			const connection = new WebSocket(url);
			socket = connection;
			connection.binaryType = "arraybuffer";
			connection.addEventListener("open", () => {
				stable = setTimeout(() => {
					failures = 0;
				}, 5000);
				resize();
			});
			connection.addEventListener("message", (event) => {
				if (typeof event.data === "string") {
					try {
						const message = JSON.parse(event.data) as { type?: string; text?: string };
						if (message.type === "error") term.writeln(`\r\n${message.text ?? "Terminal unavailable"}\r\n`);
					} catch {
						// Control messages that are not JSON have no terminal representation.
					}
				} else if (event.data instanceof ArrayBuffer) {
					term.write(new Uint8Array(event.data));
				} else if (event.data instanceof Blob) {
					void event.data.arrayBuffer().then((bytes) => term.write(new Uint8Array(bytes)));
				}
			});
			connection.addEventListener("close", (event) => {
				if (stable !== undefined) clearTimeout(stable);
				if (disposed || finalTerminalClose(event.code, event.reason)) return;
				term.writeln("\r\n[terminal detached; reconnecting]\r\n");
				schedule();
			});
		};
		void connect();
		return () => {
			disposed = true;
			if (retry !== undefined) clearTimeout(retry);
			if (stable !== undefined) clearTimeout(stable);
			observer.disconnect();
			socket?.close();
			term.dispose();
		};
	}, [run, attach]);

	return (
		<div className={styles.page}>
			<div ref={host} className={styles.terminal} data-claude-terminal="" />
			<ErrorLine text={action.error} />
		</div>
	);
}

export const TERMINAL_VIEW = {
	id: ClaudeTerminalView,
	title: messages.message("terminal"),
	area: "main",
	component: ClaudeTerminal,
	read: ["record"],
	keepMounted: true,
} as const;
