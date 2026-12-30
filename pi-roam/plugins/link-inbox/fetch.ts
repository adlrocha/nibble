// Fetching a saved link's content, on the server: X/Twitter posts through the public FxTwitter JSON API, ordinary
// pages as HTML with the readable text extracted, PDFs with `pdftotext`, and — only when asked for a full thread or
// a plain fetch failed — through the owner's logged-in Chromium (nibble's `browser` script, read-only commands).
// Every fetch is read-only, bounded in size and time, and never follows a redirect to a local address (SSRF guard).

import { spawn } from "node:child_process";
import { lookup as dnsLookup, lookup } from "node:dns/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, isIPv6 } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SOURCE_MAX } from "./contract.ts";

/** What a fetch produced: the source text and how it describes itself. */
export type Fetched = {
	readonly text: string;
	readonly title?: string;
	readonly author?: string;
	readonly fetcher: "fxtwitter" | "web" | "pdf" | "browser";
	/** Set when a browser pass could add more (an X post's reply chain). */
	readonly threadAvailable?: string;
};

/** A fetch that couldn't produce text, in one line a person can act on. */
export class FetchFailure extends Error {}

const FETCH_TIMEOUT_MS = 30_000;
const BROWSER_TIMEOUT_MS = 90_000;
const HTML_MAX_BYTES = 4 * 1024 * 1024;
const PDF_MAX_BYTES = 30 * 1024 * 1024;
const TEXT_MAX_BYTES = SOURCE_MAX * 2;

/** Fetches `url`, choosing the fetcher from its shape. `fullThread` forces the browser pass for an X post. */
export async function fetchLink(url: string, options?: { readonly fullThread?: boolean }): Promise<Fetched> {
	const parsed = parseHttpUrl(url);
	if (isXStatus(parsed)) {
		if (options?.fullThread === true) return fetchWithBrowser(url, { thread: true });
		try {
			return await fetchX(parsed);
		} catch (error) {
			// A public post FxTwitter can't read (protected, deleted, API down): the owner's browser may read it.
			try {
				return await fetchWithBrowser(url, { thread: false });
			} catch {
				throw error instanceof FetchFailure ? error : new FetchFailure(messageOf(error));
			}
		}
	}
	if (looksLikePdf(parsed)) return fetchPdf(url);
	return fetchWeb(url);
}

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

/** Whether `url` names an X/Twitter status. */
export function isXStatus(url: URL): boolean {
	const host = url.hostname.replace(/^www\./, "");
	return (
		(host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com") &&
		/^\/[^/]+\/status(?:es)?\/\d+/.test(url.pathname)
	);
}

/** The status id of an X/Twitter URL, or undefined. */
export function xStatusId(url: URL): string | undefined {
	return url.pathname.match(/^\/[^/]+\/status(?:es)?\/(\d+)/)?.[1];
}

function looksLikePdf(url: URL): boolean {
	return url.pathname.toLowerCase().endsWith(".pdf");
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
		const mappedHex = host.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)?.[0];
		if (mappedHex !== undefined && /^::(?:ffff:)?[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host) && !/^::$/.test(host))
			return true; // ::/96 and ::ffff:0:0/96 space: not a public destination.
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

/** An X post through FxTwitter's public JSON API: the post, its author, quoted post and community note. */
async function fetchX(url: URL): Promise<Fetched> {
	const id = xStatusId(url);
	if (id === undefined) throw new FetchFailure("This X link has no post id.");
	const api = `https://api.fxtwitter.com/i/status/${id}`;
	const { bytes } = await getBytes(api, "application/json", TEXT_MAX_BYTES);
	let data: FxTweet;
	try {
		const parsed = JSON.parse(new TextDecoder().decode(bytes)) as {
			code?: number;
			message?: string;
			tweet?: FxTweet;
		};
		if (parsed.tweet === undefined) throw new FetchFailure(parsed.message ?? "FxTwitter couldn't read this post.");
		data = parsed.tweet;
	} catch (error) {
		if (error instanceof FetchFailure) throw error;
		throw new FetchFailure("FxTwitter sent an unreadable answer.");
	}
	const author = data.author?.screen_name ?? data.author?.name;
	const parts: string[] = [];
	parts.push(`X post by @${author ?? "unknown"}${data.author?.name !== undefined ? ` (${data.author.name})` : ""}`);
	if (data.created_at !== undefined) parts.push(`Posted: ${data.created_at}`);
	parts.push("", data.text ?? data.raw_text?.text ?? "");
	if (data.quote !== undefined) {
		const quoted = data.quote;
		parts.push(
			"",
			"--- Quoted post ---",
			`@${quoted.author?.screen_name ?? "unknown"}: ${quoted.text ?? quoted.raw_text?.text ?? ""}`,
		);
	}
	if (data.community_note?.text !== undefined) {
		parts.push("", "--- Community note ---", data.community_note.text);
	}
	if (data.replies !== undefined || data.retweets !== undefined || data.likes !== undefined) {
		parts.push(
			"",
			`Engagement: ${data.replies ?? "?"} replies, ${data.retweets ?? "?"} reposts, ${data.likes ?? "?"} likes, ${data.views ?? "?"} views`,
		);
	}
	const media = data.media?.all ?? [];
	if (media.length > 0) {
		parts.push("", "Media in the post (not read):");
		for (const item of media) if (item.url !== undefined) parts.push(`- ${item.type ?? "media"}: ${item.url}`);
	}
	return {
		text: parts.join("\n"),
		title: data.text?.slice(0, 80),
		author: author === undefined ? undefined : `@${author}`,
		fetcher: "fxtwitter",
		threadAvailable:
			"If this post is part of a longer thread by the same author, use “Fetch full thread” to read the replies too.",
	};
}

type FxTweet = {
	text?: string;
	raw_text?: { text?: string };
	created_at?: string;
	author?: { screen_name?: string; name?: string };
	replies?: number;
	retweets?: number;
	likes?: number;
	views?: number;
	quote?: FxTweet;
	community_note?: { text?: string };
	media?: { all?: { type?: string; url?: string }[] };
};

/** An ordinary web page: HTML stripped to readable text; a PDF answered by content type goes to `pdftotext`. */
async function fetchWeb(url: string): Promise<Fetched> {
	const { bytes, contentType } = await getBytes(
		url,
		"text/html,application/xhtml+xml,application/pdf,text/plain",
		(contentType) => (contentType.includes("application/pdf") ? PDF_MAX_BYTES : HTML_MAX_BYTES),
	);
	if (contentType.includes("application/pdf") || looksLikePdf(parseHttpUrl(url))) return pdfText(bytes, url);
	if (contentType.startsWith("text/plain")) {
		return { text: new TextDecoder().decode(bytes).slice(0, SOURCE_MAX), fetcher: "web" };
	}
	const html = new TextDecoder().decode(bytes);
	return { text: htmlToText(html), title: htmlTitle(html), fetcher: "web" };
}

/** A PDF's text through `pdftotext` (installed on the machine; the temp file goes away). */
async function fetchPdf(url: string): Promise<Fetched> {
	const { bytes } = await getBytes(url, "application/pdf", PDF_MAX_BYTES);
	return pdfText(bytes, url);
}

async function pdfText(bytes: Uint8Array, url: string): Promise<Fetched> {
	const dir = await mkdtemp(join(tmpdir(), "pi-link-inbox-"));
	try {
		const file = join(dir, "link.pdf");
		await writeFile(file, bytes);
		const { stdout, stderr, code } = await run("pdftotext", ["-layout", file, "-"], FETCH_TIMEOUT_MS);
		if (code !== 0) throw new FetchFailure(`pdftotext couldn't read this PDF: ${stderr.trim().slice(0, 200)}`);
		return { text: stdout.slice(0, SOURCE_MAX), title: lastSegment(url), fetcher: "pdf" };
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Reads a page through the owner's logged-in Chromium (nibble's `browser` script: `start`, `tabs`, `navigate`,
 * `page` only — never eval or click). Used for protected posts and full threads; fails with a clear line when
 * Chromium isn't installed or X asks for a sign-in.
 */
async function fetchWithBrowser(url: string, options: { readonly thread: boolean }): Promise<Fetched> {
	const script = process.env.PI_LINK_INBOX_BROWSER ?? `${process.env.HOME ?? ""}/.local/bin/browser`;
	const started = await run(script, ["start"], BROWSER_TIMEOUT_MS);
	if (started.code !== 0) throw new FetchFailure(`Chromium couldn't start: ${started.stderr.trim().slice(0, 200)}`);
	// A tab of its own for this read (never navigating a tab the owner is using), closed afterwards.
	const opened = await cdpJson(`new?${encodeURIComponent(url)}`, "PUT");
	const tabId = typeof opened.id === "string" ? opened.id : undefined;
	if (tabId === undefined) throw new FetchFailure("Chromium's debug port didn't open a tab for this link.");
	try {
		let text = "";
		for (let attempt = 0; attempt < 6; attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 2_000));
			const read = await run(script, ["page", tabId], FETCH_TIMEOUT_MS);
			text = read.stdout;
			if (read.code === 0 && text.trim().length > 200) break;
		}
		if (text.trim().length === 0)
			throw new FetchFailure("The browser couldn't read this link (Chromium running and signed in to X?).");
		text = text.slice(0, SOURCE_MAX);
		if (/Log in|Sign in to X|Something went wrong/i.test(text) && text.length < 600)
			throw new FetchFailure("X asked the browser to sign in. Sign in to X in the nibble Chromium and retry.");
		return {
			text: options.thread ? `Full thread as seen in the browser:\n\n${text}` : text,
			fetcher: "browser",
			title: lastSegment(url),
		};
	} finally {
		await cdpJson(`close/${tabId}`).catch(() => ({}));
	}
}

/** One CDP HTTP endpoint call on the owner's Chromium (nibble's debug port), JSON answered. */
async function cdpJson(path: string, method = "GET"): Promise<{ readonly id?: string }> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 10_000);
	try {
		const response = await fetch(`http://localhost:9222/json/${path}`, { method, signal: controller.signal });
		if (!response.ok) throw new FetchFailure(`Chromium's debug port answered ${response.status}.`);
		return (await response.json()) as { readonly id?: string };
	} catch (error) {
		if (error instanceof FetchFailure) throw error;
		throw new FetchFailure("Chromium's debug port isn't reachable.");
	} finally {
		clearTimeout(timer);
	}
}

/** Runs a program, capturing its output; never a shell. */
function run(
	command: string,
	args: readonly string[],
	timeoutMs: number,
): Promise<{ readonly stdout: string; readonly stderr: string; readonly code: number }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new FetchFailure(`${command} took too long.`));
		}, timeoutMs);
		child.stdout.on("data", (chunk: Buffer) => {
			if (stdout.length < TEXT_MAX_BYTES) stdout += chunk.toString("utf8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			if (stderr.length < 8_000) stderr += chunk.toString("utf8");
		});
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(new FetchFailure(`${command} couldn't run: ${error.message}`));
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ stdout, stderr, code: code ?? 1 });
		});
	});
}

/** HTML to readable text: scripts/styles/navigation out, tags to whitespace, entities decoded. */
export function htmlToText(html: string): string {
	let text = html
		.replace(/<(script|style|noscript|template|svg|iframe)[^>]*>[\s\S]*?<\/\1>/gis, " ")
		.replace(/<!--[\s\S]*?-->/gis, " ")
		.replace(/<\/(p|div|article|section|li|tr|h[1-6]|blockquote|pre)>/gis, "\n")
		.replace(/<br[^>]*>/gis, "\n")
		.replace(/<[^>]+>/gis, " ");
	text = decodeEntities(text);
	const lines = text
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.filter((line) => line.length > 0);
	return lines.join("\n").slice(0, SOURCE_MAX);
}

/** The page's `<title>` (or `og:title`), decoded. */
export function htmlTitle(html: string): string | undefined {
	const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1];
	const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/is)?.[1];
	const value = og ?? title;
	return value === undefined ? undefined : decodeEntities(value).replace(/\s+/g, " ").trim().slice(0, 200);
}

/** The named and numeric HTML entities a page's text actually uses. */
export function decodeEntities(text: string): string {
	const named: Record<string, string> = {
		amp: "&",
		lt: "<",
		gt: ">",
		quot: '"',
		apos: "'",
		nbsp: " ",
		mdash: "—",
		ndash: "–",
		hellip: "…",
		lsquo: "‘",
		rsquo: "’",
		ldquo: "“",
		rdquo: "”",
	};
	return text
		.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => fromCodePoint(Number.parseInt(hex, 16)))
		.replace(/&#(\d+);/g, (_m, dec: string) => fromCodePoint(Number.parseInt(dec, 10)))
		.replace(/&([a-zA-Z]+);/g, (match, name: string) => named[name] ?? match);
}

function fromCodePoint(code: number): string {
	return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function lastSegment(url: string): string | undefined {
	try {
		const segment = new URL(url).pathname.split("/").filter(Boolean).pop();
		return segment === undefined ? undefined : decodeURIComponent(segment).slice(0, 200);
	} catch {
		return undefined;
	}
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message.slice(0, 300) : "The fetch failed.";
}
