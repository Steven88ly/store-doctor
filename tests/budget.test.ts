/**
 * Request budget + deadline (security pass, review N5). A store with
 * thousands of links can't make one audit send thousands of requests
 * or run past the function's time limit. Hitting a limit must never
 * invent findings: unchecked links stay unchecked, uncrawled pages
 * are skipped — both with an honest warning.
 */

import { describe, it, expect } from "vitest";
import { runAudit, AuditError } from "../lib/orchestrator";

const O = "https://shop.example";
const html = (body: string) =>
  new Response(`<html><head><title>Shop page title long enough here</title></head><body>${body}</body></html>`, {
    headers: { "content-type": "text/html" },
  });

/** Homepage with `links` unique internal links; every page loads fine. */
function bigStore(links: number, delayMs = 0) {
  const seen: string[] = [];
  const fake: typeof fetch = async (u, init) => {
    seen.push(`${init?.method ?? "GET"} ${String(u)}`);
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    const path = new URL(String(u)).pathname;
    if (path === "/robots.txt" || path === "/sitemap.xml") return new Response("", { status: 404 });
    if (path === "/") {
      const as = Array.from({ length: links }, (_, i) => `<a href="/pages/p${i}">P${i}</a>`).join("");
      return html(`<h1>Home</h1>${as}`);
    }
    return html(`<h1>${path}</h1>`);
  };
  return { fake, seen };
}

describe("request budget", () => {
  it("never sends more requests than the budget, however many links the store has", async () => {
    const { fake, seen } = bigStore(2000);
    const report = await runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null, maxRequests: 60 });
    expect(seen.length).toBeLessThanOrEqual(60);
    expect(report.warnings.some((w) => /request budget/i.test(w))).toBe(true);
  });

  it("doesn't turn unchecked links into broken-link findings", async () => {
    const { fake } = bigStore(2000);
    const report = await runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null, maxRequests: 60 });
    expect(report.findings.filter((f) => f.check === "links")).toEqual([]);
  });

  it("the default budget comfortably fits the demo store (~120 requests)", async () => {
    const { MAX_REQUESTS } = await import("../lib/orchestrator");
    expect(MAX_REQUESTS).toBeGreaterThanOrEqual(200);
    // ...and at 1 req/s it still fits the 300 s function limit with room for synthesis.
    expect(MAX_REQUESTS).toBeLessThanOrEqual(260);
  });
});

describe("deadline and cancellation", () => {
  it("stops crawling at the deadline and says so, without failing pages it never fetched", async () => {
    const { fake } = bigStore(30, 25);
    const report = await runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null, deadlineMs: 200 });
    expect(report.warnings.some((w) => /time limit/i.test(w))).toBe(true);
    expect(report.pagesUnreachable).toEqual([]);
    expect(report.pagesCrawled).toBeLessThan(21);
  });

  it("stops when the client goes away (request aborted)", async () => {
    const { fake, seen } = bigStore(30, 10);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 60);
    await expect(
      runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null, signal: ac.signal }),
    ).rejects.toThrow(AuditError);
    const countAtAbort = seen.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(seen.length).toBe(countAtAbort); // nothing more after the throw
  });
});
