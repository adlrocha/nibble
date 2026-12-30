// URL admission (SSRF guard), X link recognition, HTML to readable text, and the bounded HTTP transport.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeEntities, htmlTitle, htmlToText, isXStatus, xStatusId } from "../plugin/fetch.ts";
import { assertPublicUrl, getBytes, parseHttpUrl, redirectTarget, validatingLookup } from "../plugin/http.ts";

describe("link URLs", () => {
	it("takes http and https links only", () => {
		assert.equal(parseHttpUrl("https://x.com/a/status/1").hostname, "x.com");
		assert.throws(() => parseHttpUrl("not a url"));
		assert.throws(() => parseHttpUrl("ftp://example.com/file"));
		assert.throws(() => parseHttpUrl("file:///etc/passwd"));
	});

	it("refuses local addresses, the SSRF guard for a saved arbitrary URL", async () => {
		await assertPublicUrl("https://example.com/post");
		for (const url of [
			"http://localhost:8080/admin",
			"http://127.0.0.1:9222/json",
			"http://10.0.0.4/secret",
			"http://192.168.1.10/router",
			"http://172.16.0.1/internal",
			"http://169.254.169.254/latest/meta-data",
			"http://100.64.1.1/cgnat",
			"http://[::1]/",
			"http://[::]/",
			"http://[::ffff:127.0.0.1]/",
			"http://[fe80::1]/",
			"http://[fd00::1]/",
		]) {
			await assert.rejects(assertPublicUrl(url), url);
		}
	});

	it("resolves redirect targets absolutely and refuses non-http targets", () => {
		assert.equal(redirectTarget("https://a.example/post", "/next").href, "https://a.example/next");
		assert.equal(redirectTarget("https://a.example/post", "https://b.example/x").href, "https://b.example/x");
		assert.throws(() => redirectTarget("https://a.example/post", "file:///etc/passwd"));
	});

	it("recognizes X and Twitter status links and their ids", () => {
		for (const url of [
			"https://x.com/jack/status/20",
			"https://twitter.com/jack/status/20",
			"https://www.x.com/jack/status/20?s=20",
			"https://mobile.twitter.com/jack/statuses/20",
		]) {
			assert.equal(isXStatus(parseHttpUrl(url)), true, url);
			assert.equal(xStatusId(parseHttpUrl(url)), "20", url);
		}
		assert.equal(isXStatus(parseHttpUrl("https://x.com/jack")), false);
		assert.equal(isXStatus(parseHttpUrl("https://example.com/jack/status/20")), false);
	});
});

describe("HTTP transport", () => {
	it("refuses a public redirect to localhost before making a second request", async () => {
		let requests = 0;
		await assert.rejects(
			getBytes(
				"https://example.com/start",
				"text/plain",
				16,
				async () => {
					requests += 1;
					return { status: 302, headers: { location: "http://127.0.0.1/admin" }, bytes: new Uint8Array() };
				},
				assertPublicUrl,
			),
			/Local addresses/,
		);
		assert.equal(requests, 1);
	});

	it("offers only public resolved addresses to the connection", async () => {
		const addresses = await new Promise<readonly { address: string; family: number }[]>((resolve, reject) => {
			validatingLookup(
				"example.com",
				{ all: true },
				(error, answer) => {
					if (error !== null) reject(error);
					else resolve(answer as { address: string; family: number }[]);
				},
				async () => [
					{ address: "93.184.216.34", family: 4 },
					{ address: "127.0.0.1", family: 4 },
				],
			);
		});
		assert.deepEqual(addresses, [{ address: "93.184.216.34", family: 4 }]);
		await assert.rejects(
			new Promise((resolve, reject) => {
				validatingLookup(
					"example.com",
					{ all: true },
					(error) => (error === null ? resolve(undefined) : reject(error)),
					async () => [{ address: "127.0.0.1", family: 4 }],
				);
			}),
			/local address/,
		);
	});
});

describe("HTML to text", () => {
	it("drops scripts, styles and tags, keeps paragraphs and decodes entities", () => {
		const html = `<html><head><title>An &amp; interesting post</title><style>body { color: red }</style></head>
			<body><nav><a href="/">Home</a></nav><article><p>First &ldquo;point&rdquo; &amp; more.</p>
			<p>Second point with &#8212; a dash &#x2014; too.</p><script>alert(1)</script></article></body></html>`;
		const text = htmlToText(html);
		assert.equal(htmlTitle(html), "An & interesting post");
		assert.ok(text.includes("First “point” & more."), text);
		assert.ok(text.includes("Second point with — a dash — too."), text);
		assert.ok(!text.includes("alert"), text);
		assert.ok(!text.includes("color: red"), text);
		assert.ok(!text.includes("<p>"), text);
	});

	it("decodes numeric entities and leaves unknown named ones alone", () => {
		assert.equal(decodeEntities("&amp; &#65; &#x42; &notarealentity;"), "& A B &notarealentity;");
	});
});
