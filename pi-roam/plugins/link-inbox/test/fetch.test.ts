// The fetch helpers' pure behavior: URL admission (SSRF guard), X link recognition, and HTML to readable text.
// Network fetchers are not tested here; the server tests cover the failure path a person sees.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	assertPublicUrl,
	decodeEntities,
	htmlTitle,
	htmlToText,
	isXStatus,
	parseHttpUrl,
	redirectTarget,
	xStatusId,
} from "../fetch.ts";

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
