// A short-lived attachment to Claude's official TUI. Closing the socket kills only `claude attach`; the native
// background session keeps running. No terminal controller or credential is persisted by this plugin.
import {
	type Ctx,
	checkValue,
	contribute,
	type FacetHost,
	forbidden,
	type PiRoamPrincipal,
	type Self,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
	abortWhenLost,
	Http,
	type HttpRequest,
	OneThing,
	type RemoteTerminal,
	Things,
	type WebSocketHandle,
} from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { ClaudeController, ClaudeSessionId, ClaudeSessionKind } from "./claude-contract.ts";
import { messages } from "./claude-messages.ts";
import { ClaudeStore } from "./claude-store.ts";
import { nibblePlugin } from "./plugin.ts";

const ATTACH_PATH = "/x/nibble.sessions/claude-attach";
const MAX_BACKLOG = 8 * 1024 * 1024;

export async function attachUrl(thing: ClaudeSessionId, ctx: Ctx<PiRoamPrincipal>): Promise<string> {
	const principal = ctx.principal;
	if (principal?.kind !== "person" || principal.signIn === undefined) {
		throw forbidden("claude: attaching needs a person's sign-in");
	}
	const signIns = await ctx.get(SignIns, {});
	return (await signIns.urlToken({ signIn: principal.signIn, path: `${ATTACH_PATH}/${thing}` }, ctx)).url;
}

export function serveClaudeTerminal(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, nibblePlugin.id("claude-terminal"), (self) => {
		self.contribute(Http, {
			sockets: {
				[`${ATTACH_PATH}/:thing`]: (socket, request, ctx) => attach(socket, request, self, ctx),
			},
		});
	});
}

type ServerSelf = Self<PiRoamPrincipal>;

async function attach(socket: WebSocketHandle, request: HttpRequest, self: ServerSelf, ctx: Ctx): Promise<void> {
	const asked = request.params.thing;
	if (asked === undefined || checkValue(ClaudeSessionId, asked) !== undefined || ctx.principal?.kind !== "person") {
		socket.close(1008, "invalid");
		return;
	}
	const thing = asked as ClaudeSessionId;
	let terminal: RemoteTerminal | undefined;
	let release = () => {};
	let closed = socket.readyState !== socket.OPEN;
	const detach = () => {
		const releaseHeld = release;
		release = () => {};
		releaseHeld();
		const opened = terminal;
		terminal = undefined;
		opened?.detach();
	};
	const closedNow = () => closed || socket.readyState !== socket.OPEN;
	socket.once("close", () => {
		closed = true;
		detach();
	});
	try {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		// Holding the thing as the signed-in person applies the kind's owner-only admission for the whole connection.
		const held = await ctx.get(ClaudeSessionKind.contract, { workspace: pi, thing });
		release = () => held.release();
		if (closedNow()) {
			detach();
			return;
		}
		const store = await ctx.get(ClaudeStore, {});
		const stored = await store.findThing({ thing }, ctx);
		const controller = await ctx.get(ClaudeController, {});
		const record =
			stored === null
				? undefined
				: controller.records.value.find((candidate) => candidate.sessionId === stored.sessionId);
		if (record === undefined || record.id === "") {
			socket.close(1008, "gone");
			detach();
			return;
		}
		const lost = new AbortController();
		abortWhenLost(held, "attach", lost, ctx);
		lost.signal.addEventListener("abort", () => socket.close(1008, "forbidden"), { once: true });
		socket.once("close", () => lost.abort());
		const device = (await ctx.get(OneThing, { kind: ThisDevice.name })).thing.value;
		const machine = await reachMachine(things, self.registry(MachineConnections).value, pi, device, ctx);
		if (closedNow()) {
			detach();
			return;
		}
		if (machine?.terminals === undefined) {
			socket.send(JSON.stringify({ type: "error", text: messages.render(messages.message("terminalUnavailable")) }));
			socket.close(1011, "unavailable");
			detach();
			return;
		}
		terminal = await machine.terminals.open({
			cwd: record.cwd,
			argv: [process.env.NIBBLE_CLAUDE_BIN ?? "claude", "attach", record.id],
			env: { TERM: "xterm-256color" },
			cols: 100,
			rows: 32,
			onData: (bytes) => {
				if (socket.readyState !== socket.OPEN) return;
				if (socket.bufferedAmount > MAX_BACKLOG) {
					socket.terminate();
					return;
				}
				socket.send(bytes, { binary: true });
			},
		});
		if (closedNow()) {
			detach();
			return;
		}
		void terminal.exited.then(
			() => socket.close(1000, "ended"),
			() => socket.close(1011, "ended"),
		);
		socket.on("message", (data: Buffer | ArrayBuffer | Buffer[], binary: boolean) => {
			if (socket.readyState !== socket.OPEN || terminal === undefined) return;
			if (binary) {
				const bytes = Array.isArray(data)
					? Buffer.concat(data)
					: data instanceof ArrayBuffer
						? new Uint8Array(data)
						: data;
				terminal.write(bytes);
				return;
			}
			try {
				const message = JSON.parse(String(data)) as { type?: unknown; cols?: unknown; rows?: unknown };
				if (
					message.type === "resize" &&
					typeof message.cols === "number" &&
					typeof message.rows === "number" &&
					Number.isInteger(message.cols) &&
					Number.isInteger(message.rows)
				) {
					terminal.resize(Math.max(2, Math.min(500, message.cols)), Math.max(2, Math.min(200, message.rows)));
				}
			} catch {
				// Unknown control input is ignored; it never reaches Claude as a command.
			}
		});
	} catch (error) {
		if (socket.readyState === socket.OPEN) {
			socket.send(JSON.stringify({ type: "error", text: error instanceof Error ? error.message : String(error) }));
			socket.close(1011, "failed");
		}
		detach();
	}
}
