/**
 * Resource limits (security pass, finding 3): one hostile page can't
 * exhaust the function's memory. Bodies are capped whether or not
 * the server declares Content-Length, and non-HTML isn't parsed.
 */

import { describe, it, expect } from "vitest";
import { PoliteFetcher, staticFetch, MAX_PAGE_BYTES } from "../lib/crawl";
import { readCapped } from "../lib/readCapped";

/** A body streamed in 64 KB chunks with no Content-Length header. */
function streamed(totalBytes: number, contentType = "text/html") {
  let sent = 0;
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      if (sent >= totalBytes) return controller.close();
      const n = Math.min(65536, totalBytes - sent);
      sent += n;
      controller.enqueue(new Uint8Array(n).fill(120));
    },
  });
  return { res: new Response(body, { headers: { "content-type": contentType } }), pulled: () => pulls * 65536 };
}

describe("readCapped", () => {
  it("returns the text when under the cap", async () => {
    expect(await readCapped(new Response("hello"), 10)).toBe("hello");
  });

  it("refuses a declared oversize body without reading it", async () => {
    const res = new Response("x", { headers: { "content-length": "999999999" } });
    expect(await readCapped(res, 1000)).toBeNull();
  });

  it("stops reading an undeclared oversize stream soon after the cap", async () => {
    const s = streamed(50 * 1024 * 1024);
    expect(await readCapped(s.res, 1024 * 1024)).toBeNull();
    expect(s.pulled()).toBeLessThan(2 * 1024 * 1024);
  });
});

describe("staticFetch limits", () => {
  const fetcherFor = (res: Response) => new PoliteFetcher(async () => res, 0, 1000);

  it(`marks a page over ${MAX_PAGE_BYTES / 1024 / 1024} MB unreachable instead of buffering it`, async () => {
    const s = streamed(MAX_PAGE_BYTES + 1024 * 1024);
    const facts = await staticFetch("https://shop.example/products/huge", fetcherFor(s.res));
    expect(facts.unreachable).toBe(true);
    expect(facts.fetchError).toMatch(/too large/i);
  });

  it("doesn't parse non-HTML responses as pages", async () => {
    const res = new Response("%PDF-1.7", { headers: { "content-type": "application/pdf" } });
    const facts = await staticFetch("https://shop.example/pages/catalog", fetcherFor(res));
    expect(facts.unreachable).toBe(true);
    expect(facts.fetchError).toMatch(/not an HTML page/i);
  });

  it("still parses a normal page", async () => {
    const res = new Response("<html><head><title>Hi</title></head><body><h1>Hi</h1></body></html>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    const facts = await staticFetch("https://shop.example/", fetcherFor(res));
    expect(facts.unreachable).toBeFalsy();
    expect(facts.title).toBe("Hi");
  });
});

describe("discovery limits (review: known #3 also covers discover.ts)", () => {
  it("ignores a sitemap over the cap instead of buffering it, and falls back to homepage links", async () => {
    const { discoverPages, SITEMAP_MAX_BYTES } = await import("../lib/discover");
    expect(SITEMAP_MAX_BYTES).toBeGreaterThan(0);
    const big = streamed(SITEMAP_MAX_BYTES * 4, "application/xml");
    const fake: typeof fetch = async (u) => {
      const path = new URL(String(u)).pathname;
      if (path === "/robots.txt") return new Response("", { status: 404 });
      if (path === "/sitemap.xml") return big.res;
      return new Response(`<html><body><a href="/products/a">A</a></body></html>`, {
        headers: { "content-type": "text/html" },
      });
    };
    const r = await discoverPages("https://shop.example", new PoliteFetcher(fake, 0, 1000));
    expect(r.source).toBe("homepage-links");
    expect(r.pages).toContain("https://shop.example/products/a");
    // The download stopped near the cap, not at 4x it.
    expect(big.pulled()).toBeLessThan(SITEMAP_MAX_BYTES + 512 * 1024);
  });
});
