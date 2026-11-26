/**
 * Page discovery (AGENT.md §2, §7): sitemap first, homepage links
 * as the fallback. Respects robots.txt — a path the merchant asked
 * not to be crawled is skipped, and the skip is noted in the report.
 * Page cap enforced here: max 50 pages per audit.
 */

import * as cheerio from "cheerio";
import { PoliteFetcher } from "./crawl";

export const MAX_PAGES = 50;
export const HOMEPAGE_FALLBACK_CAP = 20;

export interface DiscoveryResult {
  pages: string[];
  /** Paths skipped because robots.txt disallows them. */
  skippedByRobots: string[];
  /** "sitemap" or "homepage-links" — which source produced the list. */
  source: "sitemap" | "homepage-links";
  warnings: string[];
  /** The parsed robots.txt, so later requests (link checks) obey it too. */
  rules: RobotsRules;
}

export interface RobotsRules {
  disallowed: string[];
}

export function parseRobotsTxt(txt: string): RobotsRules {
  const disallowed: string[] = [];
  let inWildcard = false;
  for (const rawLine of txt.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    const k = key.trim().toLowerCase();
    if (k === "user-agent") {
      inWildcard = value === "*";
    } else if (k === "disallow" && inWildcard && value) {
      disallowed.push(value);
    }
  }
  return { disallowed };
}

export function isAllowed(url: string, rules: RobotsRules): boolean {
  let path = "/";
  try {
    path = new URL(url).pathname;
  } catch {
    return false;
  }
  return !rules.disallowed.some((d) => d !== "/" && path.startsWith(d));
}

export async function fetchRobots(
  origin: string,
  fetcher: PoliteFetcher,
): Promise<RobotsRules> {
  try {
    const res = await fetcher.fetch(`${origin}/robots.txt`);
    if (!res.ok) return { disallowed: [] };
    return parseRobotsTxt(await res.text());
  } catch {
    // No robots.txt (or unreachable) = no restrictions.
    return { disallowed: [] };
  }
}

/** Child sitemaps followed from a sitemap index (Shopify ships ~4–6). */
export const MAX_CHILD_SITEMAPS = 5;

function parseSitemapXml(xml: string, origin: string): string[] {
  const urls: string[] = [];
  const $ = cheerio.load(xml, { xml: true });
  $("url > loc").each((_, el) => {
    const loc = $(el).text().trim();
    if (!loc) return;
    try {
      const u = new URL(loc);
      if (u.origin === origin) urls.push(u.href);
    } catch {
      // Skip malformed entries.
    }
  });
  return [...new Set(urls)];
}

/** Same-origin child sitemap URLs if this is a <sitemapindex>, else []. */
function parseSitemapIndex(xml: string, origin: string): string[] {
  const $ = cheerio.load(xml, { xml: true });
  const out: string[] = [];
  $("sitemapindex > sitemap > loc").each((_, el) => {
    try {
      const u = new URL($(el).text().trim());
      if (u.origin === origin) out.push(u.href);
    } catch {
      // Skip malformed entries.
    }
  });
  return out.slice(0, MAX_CHILD_SITEMAPS);
}

/**
 * Page URLs from /sitemap.xml, following one level of sitemap index.
 * Stops fetching children once the page cap is reached, so a big
 * store costs at most a handful of extra requests.
 */
async function sitemapPages(origin: string, fetcher: PoliteFetcher): Promise<string[]> {
  const res = await fetcher.fetch(`${origin}/sitemap.xml`);
  if (!res.ok) return [];
  const xml = await res.text();
  const children = parseSitemapIndex(xml, origin);
  if (children.length === 0) return parseSitemapXml(xml, origin);
  const pages: string[] = [];
  for (const child of children) {
    if (pages.length >= MAX_PAGES) break;
    try {
      const r = await fetcher.fetch(child);
      if (r.ok) pages.push(...parseSitemapXml(await r.text(), origin));
    } catch {
      // A broken child sitemap just contributes nothing.
    }
  }
  return [...new Set(pages)];
}

/** Normalize for dedupe: trailing slashes don't make a new page. */
function normalizeUrl(u: string): string {
  return u.replace(/\/+$/, "") || u;
}

/**
 * Discover the pages to audit. Sitemap first; if it is missing or
 * empty, fall back to the links on the homepage (capped at 20).
 * The store URL itself is always first in the list. All requests
 * go through the polite fetcher, so discovery is rate-limited
 * like the rest of the crawl.
 */
export async function discoverPages(
  storeUrl: string,
  fetcher: PoliteFetcher = new PoliteFetcher(fetch),
): Promise<DiscoveryResult> {
  const origin = new URL(storeUrl).origin;
  const warnings: string[] = [];
  const skippedByRobots: string[] = [];

  const rules = await fetchRobots(origin, fetcher);

  // Try the sitemap.
  try {
    {
      const pages = (await sitemapPages(origin, fetcher))
        .map(normalizeUrl)
        .filter((u) => {
          const ok = isAllowed(u, rules);
          if (!ok) skippedByRobots.push(u);
          return ok;
        });
      if (pages.length > 0) {
        const all = [normalizeUrl(storeUrl), ...pages];
        return {
          pages: [...new Set(all)].slice(0, MAX_PAGES),
          skippedByRobots,
          source: "sitemap",
          warnings,
          rules,
        };
      }
    }
  } catch {
    // Fall through to the homepage-links fallback.
  }

  warnings.push("No sitemap found — discovering pages from homepage links.");
  const homeRes = await fetcher.fetch(storeUrl);
  const homeHtml = await homeRes.text();
  const $ = cheerio.load(homeHtml);
  const pages: string[] = [normalizeUrl(storeUrl)];
  $("a[href]").each((_, el) => {
    if (pages.length >= HOMEPAGE_FALLBACK_CAP) return;
    const raw = $(el).attr("href") ?? "";
    if (!raw || raw.startsWith("#") || raw.startsWith("mailto:")) return;
    try {
      const abs = normalizeUrl(new URL(raw, storeUrl).href);
      if (new URL(abs).origin !== origin) return;
      if (!isAllowed(abs, rules)) {
        skippedByRobots.push(abs);
        return;
      }
      if (!pages.includes(abs)) pages.push(abs);
    } catch {
      // Skip malformed links.
    }
  });
  return { pages, skippedByRobots, source: "homepage-links", warnings, rules };
}
