/**
 * Tier 1 — static fetch + parse (AGENT.md §2). `fetch` the HTML,
 * parse with cheerio, extract the page facts every checker needs.
 * The model never sees raw HTML — checkers run on these facts.
 *
 * Politeness is enforced here, not hoped for: 1 request per second
 * per audit, 10s timeout, one retry, an identifying User-Agent.
 * A crawl that hammers a merchant's store is a bug, not a feature.
 */

import * as cheerio from "cheerio";
import type { PageType } from "./report";
import { readCapped } from "./readCapped";
import { BlockedUrlError, crawlPolicy, safeFetch, type UrlPolicy } from "./urlGuard";
import { pageTypeOf } from "./report";

export const USER_AGENT = "StoreDoctor/0.1 (store audit; +https://example.com/store-doctor)";
export const FETCH_TIMEOUT_MS = 10_000;
export const MIN_INTERVAL_MS = 1000;
export const MAX_IMAGE_SIZE_CHECKS = 20;
/** A single page larger than this is reported, not buffered (memory guard). */
export const MAX_PAGE_BYTES = 5 * 1024 * 1024;

export interface ImageFact {
  src: string;
  alt: string | null;
  width: number | null;
  height: number | null;
  /** Bytes from Content-Length, when the server reports it. */
  sizeBytes: number | null;
  format: string | null;
}

export interface LinkFact {
  href: string;
  text: string;
  internal: boolean;
  /** HTTP status from the link check, when run. */
  status?: number;
  ok?: boolean;
}

export interface PageFacts {
  url: string;
  tier: 1;
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  headings: { level: 1 | 2 | 3; text: string }[];
  images: ImageFact[];
  links: LinkFact[];
  jsonLd: unknown[];
  productSchema: {
    hasProduct: boolean;
    hasPrice: boolean;
    hasAvailability: boolean;
    hasImage: boolean;
  };
  scripts: { src: string | null; thirdParty: boolean }[];
  /** Visible text, whitespace-collapsed. */
  text: string;
  /** Product description text, when the page is a product page. */
  descriptionText: string | null;
  wordCount: number;
  favicon: boolean;
  viewportMeta: boolean;
  formCount: number;
  /** Inputs with no associated <label> (or aria-label). */
  unlabeledInputs: number;
  /** Buttons with no text and no aria-label. */
  emptyButtons: number;
  pageType: PageType;
  linkedFromHomepage: boolean;
  unreachable?: boolean;
  fetchError?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Polite fetcher: enforces a minimum interval between requests,
 * a timeout, one retry after 2s, and never retries 401/403.
 * The fetch implementation is injectable so tests can run against a
 * local fixture server without touching the network.
 */
/** Thrown instead of making a request once the audit was cancelled. */
export class CancelledError extends Error {
  constructor() {
    super("Audit cancelled.");
    this.name = "CancelledError";
  }
}

export class PoliteFetcher {
  private lastAt = 0;
  private count = 0;
  private fetchFn: typeof fetch;

  /**
   * @param policy which URLs may be requested, checked on every redirect
   *   hop. Defaults to crawlPolicy(origin of the first URL fetched): the
   *   audited store, vetted at the route, plus public URLs only.
   * @param signal aborts the whole audit (client went away): no request
   *   is started after it fires, and in-flight ones are cancelled.
   */
  constructor(
    fetchFn: typeof fetch = fetch,
    private minIntervalMs: number = MIN_INTERVAL_MS,
    private timeoutMs: number = FETCH_TIMEOUT_MS,
    private policy?: UrlPolicy,
    private signal?: AbortSignal,
  ) {
    // Count every request that actually goes out — redirect hops and
    // retries included — for the audit's request budget.
    this.fetchFn = (input, init) => {
      this.count++;
      return fetchFn(input, init);
    };
  }

  /** Requests sent so far (every hop and retry). */
  get requestCount(): number {
    return this.count;
  }

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    if (this.signal?.aborted) throw new CancelledError();
    const now = Date.now();
    const wait = this.minIntervalMs - (now - this.lastAt);
    if (wait > 0) await sleep(wait);
    this.policy ??= crawlPolicy(new URL(url).origin);
    try {
      const res = await this.fetchWithTimeout(url, init);
      this.lastAt = Date.now();
      return res;
    } catch (err) {
      // A refused URL is a decision, not a glitch: never retry it.
      // Nor a cancelled audit.
      if (err instanceof BlockedUrlError || this.signal?.aborted) {
        this.lastAt = Date.now();
        throw this.signal?.aborted ? new CancelledError() : err;
      }
      // One retry after 2s (AGENT.md §9). Auth failures never retry.
      if (err instanceof Response && (err.status === 401 || err.status === 403)) throw err;
      await sleep(2000);
      const res = await this.fetchWithTimeout(url, init);
      this.lastAt = Date.now();
      return res;
    }
  }

  private async fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
    return safeFetch(
      url,
      {
        ...init,
        headers: { "User-Agent": USER_AGENT, ...(init?.headers ?? {}) },
        signal: this.signal
          ? AbortSignal.any([AbortSignal.timeout(this.timeoutMs), this.signal])
          : AbortSignal.timeout(this.timeoutMs),
      },
      { fetchFn: this.fetchFn, policy: this.policy! },
    );
  }
}

function absoluteUrl(href: string, base: string): string | null {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

function imageFormat(src: string): string | null {
  const m = src.split("?")[0].match(/\.([a-z0-9]+)$/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Parse one fetched HTML document into PageFacts. Pure function —
 * every checker test builds facts through this from fixture HTML.
 */
export function parsePageFacts(html: string, url: string): PageFacts {
  const $ = cheerio.load(html);
  const baseOrigin = new URL(url).origin;

  const title = $("title").first().text().trim() || null;
  const metaDescription =
    $('meta[name="description"]').attr("content")?.trim() || null;
  const canonical = $('link[rel="canonical"]').attr("href") || null;

  const headings: PageFacts["headings"] = [];
  $("h1, h2, h3").each((_, el) => {
    const tag = (el.tagName ?? "h2").toLowerCase();
    const level = tag === "h1" ? 1 : tag === "h2" ? 2 : 3;
    const text = $(el).text().trim().replace(/\s+/g, " ");
    if (text) headings.push({ level: level as 1 | 2 | 3, text });
  });

  const images: ImageFact[] = [];
  $("img").each((_, el) => {
    const src = $(el).attr("src") || $(el).attr("data-src") || "";
    if (!src) return;
    const abs = absoluteUrl(src, url) ?? src;
    const w = $(el).attr("width");
    const h = $(el).attr("height");
    images.push({
      src: abs,
      alt: $(el).attr("alt") ?? null,
      width: w ? parseInt(w, 10) || null : null,
      height: h ? parseInt(h, 10) || null : null,
      sizeBytes: null,
      format: imageFormat(abs),
    });
  });

  const links: LinkFact[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_, el) => {
    const raw = $(el).attr("href") ?? "";
    if (!raw || raw.startsWith("#") || raw.startsWith("mailto:") || raw.startsWith("tel:")) return;
    const abs = absoluteUrl(raw, url);
    if (!abs || seen.has(abs)) return;
    seen.add(abs);
    let internal = false;
    try {
      internal = new URL(abs).origin === baseOrigin;
    } catch {
      return;
    }
    links.push({
      href: abs,
      text: $(el).text().trim().replace(/\s+/g, " ").slice(0, 80),
      internal,
    });
  });

  const jsonLd: unknown[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      jsonLd.push(JSON.parse($(el).text()));
    } catch {
      // Invalid JSON-LD is itself a schema problem; the checker sees
      // no valid Product node, which is the honest signal.
    }
  });

  const productSchema = { hasProduct: false, hasPrice: false, hasAvailability: false, hasImage: false };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === "object") {
      const rec = node as Record<string, unknown>;
      const type = rec["@type"];
      if (type === "Product" || (Array.isArray(type) && type.includes("Product"))) {
        productSchema.hasProduct = true;
        const offers = rec.offers as Record<string, unknown> | undefined;
        if (offers && typeof offers === "object") {
          if (offers.price !== undefined) productSchema.hasPrice = true;
          if (offers.availability !== undefined) productSchema.hasAvailability = true;
        }
        if (rec.image !== undefined) productSchema.hasImage = true;
      }
      Object.values(rec).forEach(walk);
    }
  };
  jsonLd.forEach(walk);

  const scripts: PageFacts["scripts"] = [];
  $("script[src]").each((_, el) => {
    const src = $(el).attr("src") ?? "";
    const abs = absoluteUrl(src, url) ?? src;
    let thirdParty = false;
    try {
      thirdParty = new URL(abs).origin !== baseOrigin;
    } catch {
      thirdParty = false;
    }
    scripts.push({ src: abs, thirdParty });
  });

  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  const wordCount = bodyText ? bodyText.split(" ").length : 0;

  // Accessibility facts: inputs with no label, buttons with no text.
  // A label counts if it wraps the input, matches its id, or the
  // input has an aria-label. A placeholder is not a label.
  const labelFor = new Set<string>();
  $("label[for]").each((_, el) => {
    const f = $(el).attr("for");
    if (f) labelFor.add(f);
  });
  let unlabeledInputs = 0;
  $("input, select, textarea").each((_, el) => {
    const $el = $(el);
    const type = ($el.attr("type") ?? "").toLowerCase();
    if (type === "hidden" || type === "submit" || type === "button") return;
    const id = $el.attr("id");
    const labelled =
      (id && labelFor.has(id)) ||
      $el.closest("label").length > 0 ||
      !!$el.attr("aria-label") ||
      !!$el.attr("aria-labelledby");
    if (!labelled) unlabeledInputs += 1;
  });
  let emptyButtons = 0;
  $("button").each((_, el) => {
    const $el = $(el);
    const text = $el.text().trim();
    const aria = $el.attr("aria-label")?.trim() ?? "";
    if (!text && !aria) emptyButtons += 1;
  });

  // Product description: Shopify themes usually put it in
  // .product__description, .product-description, or [itemprop="description"].
  const descEl = $(
    '.product__description, .product-description, [itemprop="description"], .rte',
  ).first();
  const descriptionText = descEl.length > 0 ? descEl.text().replace(/\s+/g, " ").trim() || null : null;

  return {
    url,
    tier: 1,
    title,
    metaDescription,
    canonical,
    headings,
    images,
    links,
    jsonLd,
    productSchema,
    scripts,
    text: bodyText,
    descriptionText,
    wordCount,
    favicon: $('link[rel="icon"], link[rel="shortcut icon"]').length > 0,
    viewportMeta: $('meta[name="viewport"]').length > 0,
    formCount: $("form").length,
    unlabeledInputs,
    emptyButtons,
    pageType: pageTypeOf(url),
    linkedFromHomepage: false,
  };
}

/**
 * Fetch one page and parse it. On failure (after the fetcher's one
 * retry) returns an unreachable PageFacts so the audit continues
 * and records the failure as a finding instead of dying (AGENT.md §9).
 */
export async function staticFetch(
  url: string,
  fetcher: PoliteFetcher,
): Promise<PageFacts> {
  let res: Response;
  try {
    res = await fetcher.fetch(url);
  } catch (err) {
    return unreachableFacts(url, err instanceof Error ? err.message : "fetch failed");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return unreachableFacts(url, `HTTP ${res.status}`);
  }
  const type = res.headers.get("content-type");
  if (type && !/text\/html|application\/xhtml/i.test(type)) {
    await res.body?.cancel().catch(() => {});
    return unreachableFacts(url, `not an HTML page (${type.split(";")[0]})`);
  }
  const html = await readCapped(res, MAX_PAGE_BYTES);
  if (html === null) {
    return unreachableFacts(url, `page too large (over ${MAX_PAGE_BYTES / 1024 / 1024} MB)`);
  }
  const facts = parsePageFacts(html, url);
  return facts;
}

export function unreachableFacts(url: string, reason: string): PageFacts {
  return {
    url,
    tier: 1,
    title: null,
    metaDescription: null,
    canonical: null,
    headings: [],
    images: [],
    links: [],
    jsonLd: [],
    productSchema: { hasProduct: false, hasPrice: false, hasAvailability: false, hasImage: false },
    scripts: [],
    text: "",
    descriptionText: null,
    wordCount: 0,
    favicon: false,
    viewportMeta: false,
    formCount: 0,
    unlabeledInputs: 0,
    emptyButtons: 0,
    pageType: pageTypeOf(url),
    linkedFromHomepage: false,
    unreachable: true,
    fetchError: reason,
  };
}

/**
 * Resolve image sizes with HEAD requests (Content-Length) for up to
 * MAX_IMAGE_SIZE_CHECKS images per page. Sequential, not parallel —
 * the fetcher's rate limit is per-request, so a burst would defeat
 * it. A size the server won't report stays null and the image
 * checker skips the size rule for it.
 */
export async function resolveImageSizes(
  facts: PageFacts,
  fetcher: PoliteFetcher,
  /** Per-audit cache: an image shown on many pages is HEADed once. */
  cache: Map<string, number | null> = new Map(),
  /** At most this many new HEAD requests (the audit's remaining budget). */
  maxRequests: number = MAX_IMAGE_SIZE_CHECKS,
): Promise<PageFacts> {
  const targets = facts.images.slice(0, MAX_IMAGE_SIZE_CHECKS);
  let sent = 0;
  for (const img of targets) {
    if (cache.has(img.src)) {
      img.sizeBytes = cache.get(img.src) ?? null;
      continue;
    }
    // Out of budget: leave the size unknown (never flagged), uncached.
    if (sent >= maxRequests) continue;
    sent++;
    cache.set(img.src, null);
    try {
      const res = await fetcher.fetch(img.src, { method: "HEAD" });
      const len = res.headers.get("content-length");
      if (len) img.sizeBytes = parseInt(len, 10) || null;
      cache.set(img.src, img.sizeBytes);
    } catch {
      // Size unknown — checker skips the size rule for this image.
    }
  }
  return facts;
}

/**
 * Check link statuses with HEAD requests (5s timeout each, batched).
 * A 4xx/5xx or a timeout is broken. External links are checked the
 * same way but reported as warnings, not errors, by the checker.
 */
export async function checkLinkStatuses(
  links: LinkFact[],
  fetcher: PoliteFetcher,
): Promise<LinkFact[]> {
  const out: LinkFact[] = [];
  for (const link of links) {
    try {
      const res = await fetcher.fetch(link.href, { method: "HEAD" });
      out.push({ ...link, status: res.status, ok: res.ok });
    } catch {
      out.push({ ...link, status: 0, ok: false });
    }
  }
  return out;
}
