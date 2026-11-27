/**
 * Demo store tests (PLAN.md Phase 0): the generated Larch & Co.
 * storefront must contain exactly the four planted issues, and the
 * real audit pipeline must find each one with measured evidence.
 * The store is built into a temp dir and served on 127.0.0.1 —
 * never a live merchant store.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoStore, PLANTED } from "../demo-store/build.mjs";
import { startStaticServer } from "../demo-store/serve.mjs";
import { runAudit, type AuditReport } from "../lib/orchestrator";

let outDir = "";
let baseUrl = "";
let close: () => Promise<void> = async () => {};
let report: AuditReport;
const requests: string[] = [];

beforeAll(async () => {
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "demo-store-"));
  // Server first (it reads files per request), so the build can bake
  // the real origin into the sitemap.
  const s = await startStaticServer(outDir, 0);
  baseUrl = s.baseUrl;
  close = s.close;
  buildDemoStore(outDir, baseUrl);
  const countingFetch: typeof fetch = (input, init) => {
    requests.push(`${init?.method ?? "GET"} ${String(input)}`);
    return fetch(input, init);
  };
  report = await runAudit(baseUrl, {
    fetchFn: countingFetch,
    minIntervalMs: 0,
    skipRender: true,
    callModel: null,
  });
}, 60_000);

afterAll(async () => {
  await close();
  fs.rmSync(outDir, { recursive: true, force: true });
});

const urlOf = (p: string) => `${baseUrl}${p}`;

describe("demo store — build output", () => {
  it("serves a sitemap within the 50-page cap and a robots.txt", async () => {
    const sitemap = await (await fetch(urlOf("/sitemap.xml"))).text();
    const locs = sitemap.match(/<loc>/g) ?? [];
    expect(locs.length).toBeGreaterThanOrEqual(35);
    expect(locs.length).toBeLessThanOrEqual(50);
    const robots = await fetch(urlOf("/robots.txt"));
    expect(robots.ok).toBe(true);
  });

  it("serves clean Shopify-style URLs and 404s the planted dead link", async () => {
    expect((await fetch(urlOf("/products/wool-beanie"))).status).toBe(200);
    expect((await fetch(urlOf("/collections/all"))).status).toBe(200);
    expect((await fetch(urlOf(PLANTED.brokenLinkTarget), { method: "HEAD" })).status).toBe(404);
  });

  it("hero image on the planted page is about 2 MB", async () => {
    const res = await fetch(urlOf(PLANTED.heroImage), { method: "HEAD" });
    const bytes = Number(res.headers.get("content-length"));
    expect(bytes).toBeGreaterThanOrEqual(2 * 1024 * 1024);
    expect(bytes).toBeLessThan(2.5 * 1024 * 1024);
  });
});

describe("demo store — politeness", () => {
  it("never requests the same URL twice with the same method in one audit", () => {
    const seen = new Map<string, number>();
    for (const r of requests) seen.set(r, (seen.get(r) ?? 0) + 1);
    const repeated = [...seen].filter(([, n]) => n > 1).map(([r, n]) => `${n}x ${r}`);
    expect(repeated).toEqual([]);
  });

  it("fits the 300s route budget at 1 request per second", () => {
    expect(requests.length).toBeLessThan(250);
  });
});

describe("demo store — audit finds every planted issue", () => {
  it("lists every crawled page in the report", () => {
    expect(report.pages).toHaveLength(report.pagesCrawled);
    expect(report.pages).toContain(urlOf("/products/wool-beanie"));
  });

  it("crawls the whole store with nothing unreachable", () => {
    expect(report.mode).toBe("raw");
    expect(report.pagesCrawled).toBeGreaterThanOrEqual(35);
    expect(report.pagesUnreachable).toHaveLength(0);
  });

  it("1. broken link on a product page — critical, with the HTTP status", () => {
    const f = report.findings.find(
      (x) => x.title === "Broken link: HTTP 404" && x.affectedUrls.includes(urlOf(PLANTED.brokenLinkPage)),
    );
    expect(f).toBeDefined();
    expect(f!.severity).toBe("critical");
    expect(f!.evidence[0].measured).toBe("HTTP 404");
    // It's the top-ranked finding in the report.
    expect(report.findings[0].id).toBe(f!.id);
  });

  it("2. product with no meta description", () => {
    const f = report.findings.find(
      (x) => x.title === "Missing meta description" && x.affectedUrls.includes(urlOf(PLANTED.noMetaPage)),
    );
    expect(f).toBeDefined();
  });

  it("3. ~2 MB hero image on that same product page, measured", () => {
    const f = report.findings.find(
      (x) => x.title.startsWith("Oversized image") && x.affectedUrls.includes(urlOf(PLANTED.noMetaPage)),
    );
    expect(f).toBeDefined();
    expect(f!.evidence[0].measured).toMatch(/^2\.\d MB$/);
  });

  it("4. thirty product pages missing alt text", () => {
    const altPages = new Set(
      report.findings
        .filter((x) => x.title.includes("missing alt text"))
        .flatMap((x) => x.affectedUrls),
    );
    expect(altPages.size).toBe(30);
  });

  it("finds nothing beyond the planted issues (no noise in the demo)", () => {
    const planted = (t: string) =>
      t === "Broken link: HTTP 404" ||
      t === "Missing meta description" ||
      t.startsWith("Oversized image") ||
      t === "Photographic image served as PNG" || // the 2 MB hero is a PNG
      t.includes("missing alt text");
    const unexpected = report.findings.filter((f) => !planted(f.title)).map((f) => `${f.title} @ ${f.affectedUrls[0]}`);
    expect(unexpected).toEqual([]);
  });

  it("every finding carries evidence", () => {
    for (const f of report.findings) {
      expect(f.evidence.length).toBeGreaterThan(0);
      expect(f.evidence[0].url).toMatch(/^http/);
      expect(f.evidence[0].measured.length).toBeGreaterThan(0);
    }
  });
});

describe("demo store — investigation tools", () => {
  it("search_pages finds the real scarf the broken 'Merino Scarf' link meant (no request)", async () => {
    const { makeTools } = await import("../lib/agent/tools");
    const { PoliteFetcher } = await import("../lib/crawl");
    let sent = 0;
    const fetcher = new PoliteFetcher(async (u, i) => (sent++, fetch(u, i)), 0);
    const tools = makeTools({ storeOrigin: new URL(baseUrl).origin, fetcher, cards: [], pageIndex: report.pageIndex });
    const out = await tools.find((t) => t.name === "search_pages")!.run({ query: "merino scarf" });
    expect((out.result as { bestMatch: { path: string } }).bestMatch.path).toBe("/products/wool-scarf");
    expect(sent).toBe(0);
  });
});
