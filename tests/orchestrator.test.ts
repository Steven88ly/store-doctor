/**
 * Orchestrator tests (AGENT.md §7, §9, §11): the full audit loop
 * against the local fixture store — never a real merchant store.
 * Covers degraded mode (no model key → raw findings), the full
 * path with a stubbed model, and politeness (rate limit + robots).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { runAudit, pickKeyPages, AuditError } from "../lib/orchestrator";
import { PoliteFetcher } from "../lib/crawl";
import { startFixtureServer } from "./fixtures";

let baseUrl = "";
let closeServer: () => Promise<void> = async () => {};
let log: { url: string; method: string; at: number }[] = [];

beforeAll(async () => {
  const s = await startFixtureServer();
  baseUrl = s.baseUrl;
  log = s.log;
  closeServer = s.close;
});

afterAll(async () => {
  await closeServer();
});

describe("runAudit — degraded mode (no model key)", () => {
  it("runs the full audit in raw-findings mode and finds real issues", async () => {
    const report = await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 0,
      skipRender: true,
      callModel: null,
    });
    expect(report.mode).toBe("raw");
    expect(report.pagesCrawled).toBeGreaterThanOrEqual(8);
    expect(report.pagesUnreachable).toHaveLength(0);
    // The fixture store has planted issues; the audit must find them.
    expect(report.findings.some((f) => f.title === "Missing meta description")).toBe(true);
    expect(report.findings.some((f) => f.title.startsWith("Broken link"))).toBe(true);
    expect(report.findings.some((f) => f.title.startsWith("Oversized image"))).toBe(true);
    expect(report.findings.some((f) => f.title.startsWith("Thin product description"))).toBe(true);
    expect(report.findings.some((f) => f.title === "No Product structured data")).toBe(true);
    expect(report.findings.some((f) => f.title.includes("h1 headings"))).toBe(true);
    // Every finding carries evidence.
    for (const f of report.findings) {
      expect(f.evidence.length).toBeGreaterThan(0);
      expect(f.evidence[0].measured.length).toBeGreaterThan(0);
    }
    // Ranked by impact, highest first: the store-wide duplicate
    // meta description (7 pages) outranks single-page issues.
    for (let i = 1; i < report.findings.length; i++) {
      expect(report.findings[i - 1].impact).toBeGreaterThanOrEqual(
        report.findings[i].impact,
      );
    }
    expect(report.findings[0].title).toContain("share the same meta description");
    // Robots-disallowed page was never crawled.
    expect(report.findings.some((f) => f.affectedUrls.some((u) => u.includes("/admin/")))).toBe(false);
    expect(report.warnings.some((w) => w.includes("robots.txt"))).toBe(true);
  });

  it("includes fix diffs for fixable findings", async () => {
    const report = await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 0,
      skipRender: true,
      callModel: null,
    });
    expect(report.fixes.length).toBeGreaterThan(0);
    expect(report.fixes.every((d) => d.approved === false && d.verified === false)).toBe(true);
  });
});

describe("runAudit — full path with a stubbed model", () => {
  it("runs synthesis in agent mode and strips invented numbers", async () => {
    const stubModel = async () =>
      JSON.stringify({
        summary: [
          "9 issues found across the store.",
          "Fix the broken link first — 47% of visitors leave on a 404.",
          "Alt text and meta descriptions can wait.",
        ],
        explanations: {},
      });
    const report = await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 0,
      skipRender: true,
      callModel: stubModel,
    });
    expect(report.mode).toBe("agent");
    expect(report.summary.join(" ")).not.toContain("47%");
    expect(report.strippedSentences.length).toBeGreaterThan(0);
  });
});

describe("runAudit — validation", () => {
  it("rejects a non-URL", async () => {
    await expect(runAudit("not a url", { minIntervalMs: 0 })).rejects.toThrow(AuditError);
  });

  it("rejects a non-http(s) URL", async () => {
    await expect(runAudit("ftp://example.com", { minIntervalMs: 0 })).rejects.toThrow(AuditError);
  });
});

describe("pickKeyPages", () => {
  it("picks homepage + up to 5 products + 2 collections + cart", async () => {
    const report = await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 0,
      skipRender: true,
      callModel: null,
    });
    expect(report.pagesCrawled).toBeGreaterThan(0);
    // Direct unit check of the picker with synthetic pages.
    const { parsePageFacts } = await import("../lib/crawl");
    const pages = [
      parsePageFacts("<html><head><title>Home</title></head><body><h1>Home</h1></body></html>", `${baseUrl}/`),
      parsePageFacts("<html><head><title>P</title></head><body><h1>P</h1></body></html>", `${baseUrl}/products/a`),
      parsePageFacts("<html><head><title>P</title></head><body><h1>P</h1></body></html>", `${baseUrl}/products/b`),
      parsePageFacts("<html><head><title>C</title></head><body><h1>C</h1></body></html>", `${baseUrl}/collections/sale`),
      parsePageFacts("<html><head><title>Cart</title></head><body><h1>Cart</h1></body></html>", `${baseUrl}/cart`),
    ];
    const picked = pickKeyPages(pages);
    expect(picked.map((p) => p.url)).toEqual([
      `${baseUrl}/`,
      `${baseUrl}/products/a`,
      `${baseUrl}/products/b`,
      `${baseUrl}/collections/sale`,
      `${baseUrl}/cart`,
    ]);
  });
});

describe("politeness", () => {
  it("spaces requests to the store at minIntervalMs / STORE_CONCURRENCY", async () => {
    // 300 ms per host, 3 lanes to the store -> starts at least 100 ms apart.
    const fetcher = new PoliteFetcher(fetch, 300);
    const start = Date.now();
    await fetcher.fetch(`${baseUrl}/`);
    await fetcher.fetch(`${baseUrl}/products/red-tee`);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(90);
  });

  it("records requests against the fixture server at a polite rate", async () => {
    log.length = 0;
    await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 150,
      skipRender: true,
      callModel: null,
    });
    // Parallel, but still spaced: no two starts to the store closer than
    // ~50 ms (150 ms / 3 lanes), with 20 ms tolerance for timer jitter.
    const times = log.map((e) => e.at).sort((a, b) => a - b);
    // Arrival times jitter under load, so: the average spacing holds the
    // rate, and no two arrivals are near-simultaneous. (Exact start
    // spacing is asserted with a fake fetch in scheduler.test.ts.)
    const avg = (times[times.length - 1] - times[0]) / (times.length - 1);
    expect(avg).toBeGreaterThanOrEqual(45);
    for (let i = 1; i < times.length; i++) {
      expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(15);
    }
    // And the robots-disallowed path was never requested at all,
    // not even for a HEAD link check.
    expect(log.some((e) => e.url.includes("/admin/secret"))).toBe(false);
    // Disallowed paths that are only linked (not in the sitemap) too.
    expect(log.some((e) => e.url.includes("/admin/orders"))).toBe(false);
  });
});

describe("render degradation", () => {
  it("continues on Tier 1 facts when the renderer is unavailable", async () => {
    const report = await runAudit(baseUrl, {
      fetchFn: fetch,
      minIntervalMs: 0,
      callModel: null,
      renderPageFn: async (url) => {
        const { unavailableRender } = await import("../lib/render");
        return unavailableRender(url, "Chromium not installed in this environment.");
      },
    });
    expect(report.renderAvailable).toBe(false);
    expect(report.findings.length).toBeGreaterThan(0);
    expect(report.warnings.some((w) => w.includes("Tier 2 render unavailable"))).toBe(true);
    // No raw stack/paths leak into the user-facing warning.
    expect(report.warnings.join(" ")).not.toMatch(/[A-Z]:\\|\/home\/|╔/);
  });
});
