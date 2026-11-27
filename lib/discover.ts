/**
 * Page discovery (AGENT.md §2, §7): sitemap first, homepage links
 * as the fallback. Respects robots.txt — a path the merchant asked
 * not to be crawled is skipped, and the skip is noted in the report.
 * Page cap enforced here: max 50 pages per audit.
 */

import * as cheerio from "cheerio";
import { CancelledError, PoliteFetcher } from "./crawl";
import { readCapped } from "./readCapped";
import { pageTypeOf } from "./report";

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
  /** robots.txt disallows the store URL itself — nothing may be crawled. */
  blockedByRobots?: boolean;
}

/** The rules that apply to us, after group selection (RFC 9309). */
export interface RobotsRules {
  disallowed: string[];
  allowed?: string[];
  /** Crawl-delay from our group, in ms (non-standard, but we honour it). */
  crawlDelayMs?: number;
}

/** Our product token, matched case-insensitively against User-agent lines. */
const OUR_AGENT = "storedoctor";
/** RFC 9309 §2.5: crawlers must parse at least 500 KiB. */
export const ROBOTS_MAX_BYTES = 500 * 1024;

/**
 * RFC 9309 parsing: stacked User-agent lines share one rule group; a
 * group naming StoreDoctor beats the * group; empty Disallow is a no-op.
 */
export function parseRobotsTxt(txt: string): RobotsRules {
  type Group = { agents: string[]; allow: string[]; disallow: string[]; delay?: number };
  const groups: Group[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const k = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (k === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], allow: [], disallow: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current || !value) continue;
    if (k === "crawl-delay") {
      const secs = Number(value);
      if (Number.isFinite(secs) && secs > 0) current.delay = secs * 1000;
    } else if (k === "disallow") current.disallow.push(value);
    else if (k === "allow") current.allow.push(value);
  }
  const ours = groups.filter((g) => g.agents.some((a) => a !== "*" && OUR_AGENT.includes(a.replace(/\/.*$/, ""))));
  const chosen = ours.length > 0 ? ours : groups.filter((g) => g.agents.includes("*"));
  const delays = chosen.map((g) => g.delay).filter((d): d is number => d !== undefined);
  return {
    disallowed: chosen.flatMap((g) => g.disallow),
    allowed: chosen.flatMap((g) => g.allow),
    ...(delays.length > 0 ? { crawlDelayMs: Math.max(...delays) } : {}),
  };
}

/** Does a robots pattern (with * and $) match this path+query? */
function patternMatches(pattern: string, target: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${re}${anchored ? "$" : ""}`).test(target);
}

/** Longest matching rule wins; Allow wins a tie; no match = allowed. */
export function isAllowed(url: string, rules: RobotsRules): boolean {
  let target: string;
  try {
    const u = new URL(url);
    target = u.pathname + u.search;
  } catch {
    return false;
  }
  let best = -1;
  let allowed = true;
  for (const d of rules.disallowed) {
    if (patternMatches(d, target) && d.length > best) {
      best = d.length;
      allowed = false;
    }
  }
  for (const a of rules.allowed ?? []) {
    if (patternMatches(a, target) && a.length >= best) {
      best = a.length;
      allowed = true;
    }
  }
  return allowed;
}

/**
 * RFC 9309 §2.3.1: 4xx means no robots.txt (crawl freely); 5xx or an
 * unreachable server means assume complete disallow. Reads at most
 * 500 KiB — anything past that is ignored, not buffered.
 */
export async function fetchRobots(
  origin: string,
  fetcher: PoliteFetcher,
): Promise<RobotsRules> {
  const disallowAll: RobotsRules = { disallowed: ["/"] };
  let res: Response;
  try {
    res = await fetcher.fetch(`${origin}/robots.txt`);
  } catch (err) {
    // A cancelled audit isn't an unreachable robots.txt.
    if (err instanceof CancelledError) throw err;
    return disallowAll;
  }
  if (res.status >= 500) return disallowAll;
  if (!res.ok) return { disallowed: [] };
  return parseRobotsTxt(await readPrefix(res, ROBOTS_MAX_BYTES));
}

/** First maxBytes of a body as text; the rest is never downloaded. */
async function readPrefix(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

/** Child sitemaps followed from a sitemap index (Shopify ships ~4–6). */
export const MAX_CHILD_SITEMAPS = 5;
/** A sitemap (or homepage, in the fallback) bigger than this is skipped, not buffered. */
export const SITEMAP_MAX_BYTES = 5 * 1024 * 1024;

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
 * Reads every child (at most MAX_CHILD_SITEMAPS) so a big store with a
 * products sitemap first still contributes collections and pages —
 * discoverPages then samples across page types.
 */
async function sitemapPages(origin: string, fetcher: PoliteFetcher): Promise<string[]> {
  const res = await fetcher.fetch(`${origin}/sitemap.xml`);
  if (!res.ok) return [];
  const xml = await readCapped(res, SITEMAP_MAX_BYTES);
  if (xml === null) return [];
  const children = parseSitemapIndex(xml, origin);
  if (children.length === 0) return parseSitemapXml(xml, origin);
  const pages: string[] = [];
  for (const child of children) {
    try {
      const r = await fetcher.fetch(child);
      if (r.ok) {
        const childXml = await readCapped(r, SITEMAP_MAX_BYTES);
        if (childXml !== null) pages.push(...parseSitemapXml(childXml, origin));
      }
    } catch {
      // A broken child sitemap just contributes nothing.
    }
  }
  return [...new Set(pages)];
}

/**
 * Pick up to `max` URLs, round-robin across page types (home, product,
 * collection, page, …), keeping sitemap order within each type. A store
 * with 5,000 products still gets its collections and content pages
 * audited instead of the first 50 products. The first URL (the store
 * URL) always stays first.
 */
export function samplePages(urls: string[], max: number): string[] {
  if (urls.length <= max) return urls;
  const [first, ...rest] = urls;
  const byType = new Map<string, string[]>();
  for (const u of rest) {
    const t = pageTypeOf(u);
    const list = byType.get(t) ?? [];
    list.push(u);
    byType.set(t, list);
  }
  const out = [first];
  const queues = [...byType.values()];
  while (out.length < max && queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      const next = q.shift();
      if (next !== undefined && out.length < max) out.push(next);
    }
  }
  return out;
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

  // The merchant asked crawlers not to visit this URL: stop here,
  // before even the sitemap is requested.
  if (!isAllowed(storeUrl, rules)) {
    return { pages: [], skippedByRobots: [normalizeUrl(storeUrl)], source: "sitemap", warnings, rules, blockedByRobots: true };
  }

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
          pages: samplePages([...new Set(all)], MAX_PAGES),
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
  const homeHtml = (await readCapped(homeRes, SITEMAP_MAX_BYTES)) ?? "";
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
