/**
 * Parallel but polite (sprint: latency cut). Politeness is per host:
 * a few requests in flight to the store, one at a time to any other
 * host, Crawl-delay and 429 Retry-After honoured, a hard request
 * budget. All against fake fetch functions — never a real store.
 */

import { describe, it, expect } from "vitest";
import {
  BudgetExhaustedError,
  EXTERNAL_HOSTS_IN_PARALLEL,
  PoliteFetcher,
  RateLimitedError,
  STORE_CONCURRENCY,
  retryAfterMs,
} from "../lib/crawl";
import { parseRobotsTxt, samplePages } from "../lib/discover";

const STORE = "https://shop.example";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A fake fetch that tracks how many requests are in flight per host. */
function tracking(delayMs = 30, respond: (url: string) => Response = () => new Response("ok")) {
  const inFlight = new Map<string, number>();
  const peak = new Map<string, number>();
  let peakHosts = 0;
  const starts: { url: string; at: number }[] = [];
  const fn: typeof fetch = async (u) => {
    const url = String(u);
    const host = new URL(url).host;
    starts.push({ url, at: Date.now() });
    inFlight.set(host, (inFlight.get(host) ?? 0) + 1);
    peak.set(host, Math.max(peak.get(host) ?? 0, inFlight.get(host)!));
    const externalHosts = [...inFlight].filter(([h, n]) => h !== "shop.example" && n > 0).length;
    peakHosts = Math.max(peakHosts, externalHosts);
    await sleep(delayMs);
    inFlight.set(host, inFlight.get(host)! - 1);
    return respond(url);
  };
  return { fn, peak, starts, peakExternalHosts: () => peakHosts };
}

const fetcherFor = (fn: typeof fetch, interval = 0) =>
  new PoliteFetcher(fn, interval, 1000, () => true);

describe("per-host scheduler", () => {
  it(`never has more than ${STORE_CONCURRENCY} requests in flight to the store`, async () => {
    const t = tracking();
    const f = fetcherFor(t.fn);
    await f.fetch(`${STORE}/`);
    await Promise.all(Array.from({ length: 12 }, (_, i) => f.fetch(`${STORE}/p${i}`)));
    expect(t.peak.get("shop.example")).toBe(STORE_CONCURRENCY);
  });

  it("sends one request at a time to any other host, and several hosts in parallel", async () => {
    const t = tracking();
    const f = fetcherFor(t.fn);
    await f.fetch(`${STORE}/`);
    const hosts = ["a.example", "b.example", "c.example", "d.example", "e.example", "f.example"];
    await Promise.all(hosts.flatMap((h) => [1, 2, 3].map((i) => f.fetch(`https://${h}/x${i}`))));
    for (const h of hosts) expect(t.peak.get(h)).toBe(1);
    expect(t.peakExternalHosts()).toBeGreaterThan(1);
    expect(t.peakExternalHosts()).toBeLessThanOrEqual(EXTERNAL_HOSTS_IN_PARALLEL);
  });

  it("spaces starts to the store by minIntervalMs / concurrency", async () => {
    const t = tracking(0);
    const f = fetcherFor(t.fn, 150); // store: 50 ms apart
    await Promise.all(Array.from({ length: 6 }, (_, i) => f.fetch(`${STORE}/p${i}`)));
    const at = t.starts.map((s) => s.at).sort((a, b) => a - b);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(35);
  });

  it("honours robots.txt Crawl-delay: one at a time, that far apart", async () => {
    expect(parseRobotsTxt("User-agent: *\nCrawl-delay: 2\nDisallow: /admin").crawlDelayMs).toBe(2000);
    expect(parseRobotsTxt("User-agent: *\nDisallow: /admin").crawlDelayMs).toBeUndefined();
    const t = tracking(0);
    const f = fetcherFor(t.fn);
    await f.fetch(`${STORE}/robots.txt`);
    f.setCrawlDelay(120);
    await Promise.all([1, 2, 3].map((i) => f.fetch(`${STORE}/p${i}`)));
    expect(t.peak.get("shop.example")).toBe(1);
    const at = t.starts.slice(1).map((s) => s.at);
    expect(at[2] - at[0]).toBeGreaterThanOrEqual(220);
  });

  it("backs off on 429 with Retry-After, halves concurrency, and retries once", async () => {
    let calls = 0;
    const fn: typeof fetch = async () => {
      calls++;
      return calls === 2 ? new Response("slow down", { status: 429, headers: { "retry-after": "0.2" } }) : new Response("ok");
    };
    const f = fetcherFor(fn);
    await f.fetch(`${STORE}/`);
    const started = Date.now();
    const res = await f.fetch(`${STORE}/p`);
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
    expect(f.storeInFlightCap).toBe(1);
    expect(f.rateLimited).toBe(false);
  });

  it("two 429s stop all further requests to the store", async () => {
    let calls = 0;
    const fn: typeof fetch = async () => {
      calls++;
      return calls === 1 ? new Response("ok") : new Response("no", { status: 429, headers: { "retry-after": "0" } });
    };
    const f = fetcherFor(fn);
    await f.fetch(`${STORE}/`);
    await expect(f.fetch(`${STORE}/p`)).rejects.toBeInstanceOf(RateLimitedError);
    expect(f.rateLimited).toBe(true);
    const before = calls;
    await expect(f.fetch(`${STORE}/q`)).rejects.toBeInstanceOf(RateLimitedError);
    expect(calls).toBe(before);
  });

  it("parses Retry-After as seconds or a date, capped at 30 s", () => {
    expect(retryAfterMs("2")).toBe(2000);
    expect(retryAfterMs("9999")).toBe(30_000);
    expect(retryAfterMs(new Date(Date.now() + 3000).toUTCString())).toBeGreaterThan(1000);
    expect(retryAfterMs(null)).toBe(5000);
    expect(retryAfterMs("soon")).toBe(5000);
  });

  it("the budget is a hard cap even with parallel requests", async () => {
    const t = tracking(5);
    const f = fetcherFor(t.fn);
    f.budget = 5;
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => f.fetch(`${STORE}/p${i}`)));
    expect(t.starts.length).toBe(5);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof BudgetExhaustedError)).toHaveLength(7);
  });
});

describe("sampling a big sitemap", () => {
  it("round-robins across page types instead of taking the first N products", () => {
    const urls = [
      `${STORE}`,
      ...Array.from({ length: 100 }, (_, i) => `${STORE}/products/p${i}`),
      `${STORE}/collections/a`,
      `${STORE}/collections/b`,
      `${STORE}/pages/about`,
    ];
    const picked = samplePages(urls, 10);
    expect(picked).toHaveLength(10);
    expect(picked[0]).toBe(STORE);
    expect(picked).toContain(`${STORE}/collections/a`);
    expect(picked).toContain(`${STORE}/collections/b`);
    expect(picked).toContain(`${STORE}/pages/about`);
  });

  it("leaves a small list alone", () => {
    const urls = [STORE, `${STORE}/products/a`];
    expect(samplePages(urls, 10)).toEqual(urls);
  });
});
