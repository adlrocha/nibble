// The requests behind a saved link's fetch, and their guard: http(s) only, bounded in size and time, and never to a
// local address (SSRF), whether named, resolved or redirected to.

import { lookup as dnsLookup, lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, isIPv6 } from "node:net";

/** How long one request, or one program that reads a page, may take. */
export const FETCH_TIMEOUT_MS = 30_000;

/** A fetch that couldn't produce text, in one line a person can act on. */
export class FetchFailure extends Error {}

/** The absolute target of a redirect's `location`, refused when it is not an http(s) URL. */
export function redirectTarget(current: string, location: string): URL {
	return parseHttpUrl(new URL(location, current).href);
}

/** Parses an http(s) URL, refusing anything else. */
export function parseHttpUrl(url: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new FetchFailure("This isn't a valid URL.");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
		throw new FetchFailure("Only http:// and https:// links can be fetched.");
	return parsed;
}

/** A response body's byte limit, decided from its content type when the format is not known by the URL. */
export type BodyLimit = number | ((contentType: string) => number);

/** A fetched byte body with its final content type, bounded and timed out. */
export async function getBytes(
	url: string,
	accept: string,
	maxBytes: BodyLimit,
	request: (
		url: string,
		accept: string,
		maxBytes: BodyLimit,
		signal: AbortSignal,
	) => Promise<Requested> = requestBytes,
	validate: (url: string) => Promise<void> = assertPublicUrl,
): Promise<{ readonly bytes: Uint8Array; readonly contentType: string }> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		// Redirects are followed by hand: every hop is validated *before* it is requested, and the request
		// itself resolves through `validatingLookup`, so the address validated is the one connected to.
		let current = url;
		let answered: Requested | undefined;
		for (let hop = 0; hop < 6; hop += 1) {
			await validate(current);
			const response = await request(current, accept, maxBytes, controller.signal);
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.location;
				if (location === undefined) throw new FetchFailure("The site redirected without a target.");
				current = redirectTarget(current, location).href;
				continue;
			}
			answered = response;
			break;
		}
		if (answered === undefined) throw new FetchFailure("Too many redirects.");
		if (answered.status < 200 || answered.status >= 300)
			throw new FetchFailure(`The site answered ${answered.status}.`);
		return { bytes: answered.bytes, contentType: answered.headers["content-type"] ?? "" };
	} catch (error) {
		if (controller.signal.aborted) throw new FetchFailure("The site took too long to answer.");
		if (error instanceof FetchFailure) throw error;
		throw new FetchFailure(messageOf(error));
	} finally {
		clearTimeout(timer);
	}
}

/** One response's status, headers and bounded body. */
export type Requested = {
	readonly status: number;
	readonly headers: Readonly<Record<string, string | undefined>>;
	readonly bytes: Uint8Array;
};

/**
 * A GET over Node's http(s), with the DNS lookup pinned to validation: `lookup` answers the connection's
 * address only after checking it is public, so a rebinding DNS server can't give validation a public
 * address and the connection a private one. The Host header and TLS SNI keep the hostname.
 */
function requestBytes(url: string, accept: string, maxBytes: BodyLimit, signal: AbortSignal): Promise<Requested> {
	return new Promise((resolve, reject) => {
		const parsed = parseHttpUrl(url);
		const request = (parsed.protocol === "https:" ? httpsRequest : httpRequest)(
			parsed,
			{
				method: "GET",
				headers: { accept, "user-agent": "PiRoamLinkInbox/0.1 (+personal read-later)" },
				lookup: validatingLookup as unknown as import("node:net").LookupFunction,
				signal,
			},
			(response) => {
				const chunks: Uint8Array[] = [];
				const limit = typeof maxBytes === "function" ? maxBytes(response.headers["content-type"] ?? "") : maxBytes;
				let size = 0;
				response.on("data", (chunk: Buffer) => {
					size += chunk.byteLength;
					if (size > limit) {
						response.destroy(new FetchFailure("The content is too large to keep."));
						return;
					}
					chunks.push(chunk);
				});
				response.on("end", () => {
					const bytes = new Uint8Array(size);
					let offset = 0;
					for (const chunk of chunks) {
						bytes.set(chunk, offset);
						offset += chunk.byteLength;
					}
					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers as Record<string, string | undefined>,
						bytes,
					});
				});
				response.on("error", reject);
			},
		);
		request.on("error", reject);
		request.end();
	});
}

/** `http(s).request`'s `lookup`: only public addresses are offered to the connection. */
export function validatingLookup(
	hostname: string,
	options: { all?: boolean },
	callback: (error: Error | null, address?: string | { address: string; family: number }[], family?: number) => void,
	resolve: (
		hostname: string,
		options: { all: true; verbatim: true },
	) => Promise<{ address: string; family: number }[]> = dnsLookup,
): void {
	if (isIP(hostname) !== 0) {
		if (options.all === true) callback(null, [{ address: hostname, family: isIP(hostname) }]);
		else callback(null, hostname, isIP(hostname));
		return;
	}
	resolve(hostname, { all: true, verbatim: true }).then(
		(addresses) => {
			const good = addresses.filter(({ address }) => !isPrivateHost(address));
			if (good.length === 0) {
				callback(new FetchFailure("This link resolves to a local address; not fetched."));
				return;
			}
			// Node's happy-eyeballs path asks for all addresses; a single one otherwise.
			if (options.all === true) callback(null, good);
			else callback(null, good[0]!.address, good[0]!.family);
		},
		(error: Error) => callback(error),
	);
}

/**
 * Refuses local targets before any request: the literal host, every resolved address (a public name that resolves
 * privately is refused too), and — in `getBytes` — every redirect hop, each checked before it is requested.
 */
export async function assertPublicUrl(url: string): Promise<void> {
	const parsed = parseHttpUrl(url);
	if (isPrivateHost(parsed.hostname)) throw new FetchFailure("Local addresses can't be saved as links.");
	// Literal IPs need no lookup; names resolve privately or not at all.
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	if (isIP(host) !== 0) return;
	let addresses: { address: string }[];
	try {
		addresses = await lookup(host, { all: true, verbatim: true });
	} catch {
		// An unresolvable host fails the fetch itself with its own error; nothing private to guard here.
		return;
	}
	for (const { address } of addresses) {
		if (isPrivateHost(address)) throw new FetchFailure("This link resolves to a local address; not fetched.");
	}
}

/** Whether a hostname or IP literal is local, private, link-local or otherwise not a public web target. */
export function isPrivateHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (
		host === "localhost" ||
		host === "localhost.localdomain" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal") ||
		host === "0.0.0.0" ||
		host === "::" ||
		host === "::1"
	)
		return true;
	if (isIPv6(host)) {
		// IPv4-mapped and IPv4-compatible forms judge by their embedded v4 address.
		const mapped = host.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/)?.[1];
		if (mapped !== undefined) return isPrivateHost(mapped);
		// ::/96 and ::ffff:0:0/96 space: not a public destination.
		if (/^::(?:ffff:)?[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host)) return true;
		return (
			host.startsWith("fe8") || // fe80::/10 link-local (fe8..feb)
			host.startsWith("fe9") ||
			host.startsWith("fea") ||
			host.startsWith("feb") ||
			host.startsWith("fc") || // fc00::/7 unique local
			host.startsWith("fd") ||
			host.startsWith("ff") // multicast
		);
	}
	return (
		/^127\./.test(host) ||
		/^0\./.test(host) ||
		/^10\./.test(host) ||
		/^192\.168\./.test(host) ||
		/^169\.254\./.test(host) ||
		/^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
		/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || // CGNAT 100.64/10
		/^198\.18\./.test(host) ||
		/^198\.19\./.test(host)
	);
}

/** What went wrong, in the one short line a row keeps. */
export function messageOf(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}
