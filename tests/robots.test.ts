/**
 * robots.txt (security pass, review N4 — politeness rule 4): RFC 9309
 * matching. The first version skipped "Disallow: /", compared `*` and
 * `$` literally (so Shopify's own default rules never matched),
 * ignored Allow, our own user-agent group, and the query string, and
 * treated a failing robots.txt as allow-all.
 */

import { describe, it, expect } from "vitest";
import { parseRobotsTxt, isAllowed, fetchRobots } from "../lib/discover";
import { PoliteFetcher } from "../lib/crawl";
import { runAudit, AuditError } from "../lib/orchestrator";

const O = "https://shop.example";

describe("parseRobotsTxt + isAllowed (RFC 9309)", () => {
  it("honours Disallow: / — nothing may be crawled", () => {
    const r = parseRobotsTxt("User-agent: *\nDisallow: /\n");
    expect(isAllowed(`${O}/`, r)).toBe(false);
    expect(isAllowed(`${O}/products/x`, r)).toBe(false);
  });

  it("matches * and $ wildcards (Shopify's default rules)", () => {
    const shopify = [
      "User-agent: *",
      "Disallow: /admin",
      "Disallow: /cart",
      "Disallow: /checkouts/",
      "Disallow: /collections/*sort_by*",
      "Disallow: /*/collections/*sort_by*",
      "Disallow: /*?*variant=*",
      "Disallow: /search",
      "Disallow: /*.atom$",
    ].join("\n");
    const r = parseRobotsTxt(shopify);
    expect(isAllowed(`${O}/collections/all?sort_by=price`, r)).toBe(false);
    expect(isAllowed(`${O}/products/tee?variant=123`, r)).toBe(false);
    expect(isAllowed(`${O}/blogs/news.atom`, r)).toBe(false);
    expect(isAllowed(`${O}/blogs/news.atom/x`, r)).toBe(true); // $ anchors the end
    expect(isAllowed(`${O}/cart`, r)).toBe(false);
    expect(isAllowed(`${O}/collections/all`, r)).toBe(true);
    expect(isAllowed(`${O}/products/tee`, r)).toBe(true);
  });

  it("uses the longest match, Allow winning ties", () => {
    const r = parseRobotsTxt("User-agent: *\nDisallow: /pages/\nAllow: /pages/shipping\n");
    expect(isAllowed(`${O}/pages/shipping`, r)).toBe(true);
    expect(isAllowed(`${O}/pages/secret`, r)).toBe(false);
    const tie = parseRobotsTxt("User-agent: *\nDisallow: /a\nAllow: /a\n");
    expect(isAllowed(`${O}/a`, tie)).toBe(true);
  });

  it("prefers a group naming StoreDoctor over the * group", () => {
    const r = parseRobotsTxt("User-agent: *\nDisallow:\n\nUser-agent: StoreDoctor\nDisallow: /\n");
    expect(isAllowed(`${O}/products/x`, r)).toBe(false);
  });

  it("applies one rule set to several stacked user-agent lines", () => {
    const r = parseRobotsTxt("User-agent: Googlebot\nUser-agent: *\nDisallow: /private\n");
    expect(isAllowed(`${O}/private/x`, r)).toBe(false);
  });

  it("an empty Disallow allows everything; other agents' rules don't apply to us", () => {
    const r = parseRobotsTxt("User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow:\n");
    expect(isAllowed(`${O}/anything`, r)).toBe(true);
  });

  it("keeps the old { disallowed } shape working", () => {
    expect(parseRobotsTxt("User-agent: *\nDisallow: /admin/\n").disallowed).toContain("/admin/");
    expect(isAllowed(`${O}/x`, { disallowed: [] })).toBe(true);
  });
});

describe("fetchRobots — failure modes (RFC 9309 §2.3.1)", () => {
  const fetcher = (res: () => Response | Promise<Response>) => new PoliteFetcher(async () => res(), 0, 1000);

  it("4xx = no robots.txt = no restrictions", async () => {
    const r = await fetchRobots(O, fetcher(() => new Response("", { status: 404 })));
    expect(isAllowed(`${O}/x`, r)).toBe(true);
  });

  it("5xx = unreachable = assume everything is disallowed", async () => {
    const r = await fetchRobots(O, fetcher(() => new Response("", { status: 503 })));
    expect(isAllowed(`${O}/`, r)).toBe(false);
  });

  it("an oversized robots.txt is cut at 500 KiB, not buffered whole", async () => {
    const big = "User-agent: *\nDisallow: /admin\n" + "# pad\n".repeat(200_000);
    const r = await fetchRobots(O, fetcher(() => new Response(big)));
    expect(isAllowed(`${O}/admin/x`, r)).toBe(false);
  });
});

describe("runAudit — store asks not to be crawled", () => {
  it("stops before crawling anything when robots.txt disallows the store URL", async () => {
    const seen: string[] = [];
    const fake: typeof fetch = async (u) => {
      seen.push(new URL(String(u)).pathname);
      if (String(u).endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /\n");
      return new Response("<html></html>", { headers: { "content-type": "text/html" } });
    };
    await expect(
      runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null }),
    ).rejects.toThrow(AuditError);
    await expect(
      runAudit(O, { fetchFn: fake, minIntervalMs: 0, skipRender: true, callModel: null }),
    ).rejects.toThrow(/robots\.txt/);
    expect(seen.every((p) => p === "/robots.txt")).toBe(true);
  });
});
