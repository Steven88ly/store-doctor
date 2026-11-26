/**
 * Discovery tests (AGENT.md §2, §9): sitemap first, homepage
 * links as the fallback, robots.txt respected, page cap enforced.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  discoverPages,
  fetchRobots,
  isAllowed,
  parseRobotsTxt,
  MAX_PAGES,
} from "../lib/discover";
import { PoliteFetcher } from "../lib/crawl";
import {
  startFixtureServer,
  startNoSitemapServer,
  ROBOTS_TXT,
} from "./fixtures";

let baseUrl = "";
let closeServer: () => Promise<void> = async () => {};

beforeAll(async () => {
  const s = await startFixtureServer();
  baseUrl = s.baseUrl;
  closeServer = s.close;
});

afterAll(async () => {
  await closeServer();
});

describe("parseRobotsTxt / isAllowed", () => {
  it("parses Disallow rules for the wildcard agent", () => {
    const rules = parseRobotsTxt(ROBOTS_TXT);
    expect(rules.disallowed).toContain("/admin/");
    expect(isAllowed(`${baseUrl}/admin/secret`, rules)).toBe(false);
    expect(isAllowed(`${baseUrl}/products/red-tee`, rules)).toBe(true);
  });

  it("allows everything when there are no rules", () => {
    expect(isAllowed(`${baseUrl}/anything`, { disallowed: [] })).toBe(true);
  });
});

describe("fetchRobots", () => {
  it("fetches and parses the fixture robots.txt", async () => {
    const rules = await fetchRobots(baseUrl, new PoliteFetcher(fetch, 0));
    expect(rules.disallowed).toContain("/admin/");
  });
});

describe("discoverPages", () => {
  it("discovers pages from the sitemap and skips robots-disallowed paths", async () => {
    const result = await discoverPages(baseUrl, new PoliteFetcher(fetch, 0));
    expect(result.source).toBe("sitemap");
    expect(result.pages[0]).toBe(baseUrl);
    expect(result.pages).toContain(`${baseUrl}/products/blue-hoodie`);
    expect(result.pages).toContain(`${baseUrl}/products/red-tee`);
    expect(result.pages).not.toContain(`${baseUrl}/admin/secret`);
    expect(result.skippedByRobots).toContain(`${baseUrl}/admin/secret`);
    expect(result.pages.length).toBeLessThanOrEqual(MAX_PAGES);
  });

  it("falls back to homepage links when there is no sitemap", async () => {
    const server = await startNoSitemapServer();
    try {
      const result = await discoverPages(server.baseUrl, new PoliteFetcher(fetch, 0));
      expect(result.source).toBe("homepage-links");
      expect(result.pages).toContain(server.baseUrl);
      expect(result.pages).toContain(`${server.baseUrl}/products/red-tee`);
      expect(result.warnings.some((w) => w.includes("No sitemap"))).toBe(true);
    } finally {
      await server.close();
    }
  });
});

describe("discoverPages — sitemap index (how real Shopify stores ship it)", () => {
  it("follows same-origin child sitemaps and ignores off-origin ones", async () => {
    const http = await import("node:http");
    const requested: string[] = [];
    const server = http.createServer((req, res) => {
      const p = (req.url ?? "/").split("?")[0];
      requested.push(p);
      const host = `http://${req.headers.host}`;
      const xml = (body: string) => {
        res.writeHead(200, { "Content-Type": "application/xml" });
        res.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
      };
      if (p === "/robots.txt") { res.writeHead(404); return res.end(); }
      if (p === "/sitemap.xml")
        return xml(`<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap><loc>${host}/sitemap_products_1.xml?from=1&amp;to=9</loc></sitemap>
<sitemap><loc>${host}/sitemap_collections_1.xml</loc></sitemap>
<sitemap><loc>https://evil.example/sitemap.xml</loc></sitemap>
</sitemapindex>`);
      if (p === "/sitemap_products_1.xml")
        return xml(`<urlset><url><loc>${host}/products/a</loc></url><url><loc>${host}/products/b</loc></url></urlset>`);
      if (p === "/sitemap_collections_1.xml")
        return xml(`<urlset><url><loc>${host}/collections/all</loc></url></urlset>`);
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    try {
      const result = await discoverPages(base, new PoliteFetcher(fetch, 0));
      expect(result.source).toBe("sitemap");
      expect(result.pages).toEqual([
        base,
        `${base}/products/a`,
        `${base}/products/b`,
        `${base}/collections/all`,
      ]);
      // Child sitemaps aren't pages to audit.
      expect(result.pages.some((u) => u.includes("sitemap_"))).toBe(false);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
