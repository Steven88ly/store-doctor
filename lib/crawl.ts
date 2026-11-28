/**
 * Tier 1 — static fetch + parse (AGENT.md §2). `fetch` the HTML,
 * parse with cheerio, extract the page facts every checker needs.
 * The model never sees raw HTML — checkers run on these facts.
 *
 * Politeness is enforced here, not hoped for: per-host limits (~3 req/s
 * to the store, 1 req/s to any other host), robots Crawl-delay, 429
 * back-off, 10s timeout, one retry, an identifying User-Agent.
 * A crawl that hammers a merchant's store is a bug, not a feature.
 */

import * as cheerio from "cheerio";
import type { PageType } from "./report";
import { readCapped } from "./readCapped";
import { BlockedUrlError, crawlPolicy, safeFetchWithUrl, type UrlPolicy } from "./urlGuard";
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
  /** HTTP status of the page fetch (0 = request failed), for reusing as a link status. */
  httpStatus?: number;
  /**
   * Not audited — the store kept us out (bot wall, password, rate limit) or
   * the budget ran out. Never a finding: a skipped page is not a broken page.
   */
  skipped?: SkipReason;
}

export type SkipReason = "bot-wall" | "password" | "rate-limited" | "budget";

/** A sleep that ends early (and throws) when the audit is cancelled. */
function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new CancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Thrown instead of making a request once the audit was cancelled. */
export class CancelledError extends Error {
  constructor() {
    super("Audit cancelled.");
    this.name = "CancelledError";
  }
}

/** The store answered 429 (or 503 + Retry-After) twice: we stop asking. */
export class RateLimitedError extends Error {
  constructor() {
    super("The store is rate-limiting us.");
    this.name = "RateLimitedError";
  }
}

/** The audit's request budget is spent: the request is never sent. */
export class BudgetExhaustedError extends Error {
  constructor() {
    super("Request budget reached.");
    this.name = "BudgetExhaustedError";
  }
}

/** Requests in flight to the audited store at once. */
export const STORE_CONCURRENCY = 3;
/** Other hosts (external links, CDNs) checked at the same time, one request each. */
export const EXTERNAL_HOSTS_IN_PARALLEL = 4;
/** Longest Retry-After / Crawl-delay we'll honour before giving up on waiting. */
export const MAX_WAIT_MS = 30_000;
const DEFAULT_RATE_LIMIT_PAUSE_MS = 5_000;

/** Per-host politeness: how many in flight, and spacing between starts. */
interface Lane {
  max: number;
  inFlight: number;
  intervalMs: number;
  nextStartAt: number;
  /** When the last request actually started (timers can fire late). */
  lastStartAt: number;
  waiters: (() => void)[];
}

function newLane(max: number, intervalMs: number): Lane {
  return { max, inFlight: 0, intervalMs, nextStartAt: 0, lastStartAt: -Infinity, waiters: [] };
}

async function acquire(lane: Lane, signal?: AbortSignal): Promise<void> {
  while (lane.inFlight >= lane.max) {
    await new Promise<void>((r) => lane.waiters.push(r));
    if (signal?.aborted) throw new CancelledError();
  }
  lane.inFlight++;
  // Reserve a start time before sleeping, so concurrent callers stagger.
  const start = Math.max(Date.now(), lane.nextStartAt);
  lane.nextStartAt = start + lane.intervalMs;
  try {
    await waitFor(start - Date.now(), signal);
    // A late timer must not bunch requests up: the gap between actual
    // starts is a floor, not just an average.
    for (let gap = Date.now() - lane.lastStartAt; gap < lane.intervalMs; gap = Date.now() - lane.lastStartAt) {
      await waitFor(lane.intervalMs - gap, signal);
    }
    lane.lastStartAt = Date.now();
  } catch (err) {
    release(lane);
    throw err;
  }
}

function release(lane: Lane): void {
  lane.inFlight--;
  lane.waiters.shift()?.();
}

/** Retry-After as milliseconds (seconds or an HTTP date), capped. */
export function retryAfterMs(header: string | null, now = Date.now()): number {
  if (!header) return DEFAULT_RATE_LIMIT_PAUSE_MS;
  const secs = Number(header.trim());
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(header) - now;
  if (!Number.isFinite(ms) || ms < 0) return DEFAULT_RATE_LIMIT_PAUSE_MS;
  return Math.min(ms, MAX_WAIT_MS);
}

const isRateLimit = (res: Response) =>
  res.status === 429 || (res.status === 503 && res.headers.has("retry-after"));

/**
 * Polite, parallel fetcher. Politeness is per host, not per audit:
 *
 * - the audited store: up to STORE_CONCURRENCY requests in flight, starts
 *   spaced minIntervalMs / STORE_CONCURRENCY apart (~3 req/s at the
 *   default) — or the robots.txt Crawl-delay, if that is slower;
 * - every other host: one request at a time, minIntervalMs apart, with at
 *   most EXTERNAL_HOSTS_IN_PARALLEL other hosts at once.
 *
 * A 429 (or 503 with Retry-After) from the store pauses it for the
 * Retry-After (capped), halves its concurrency and retries once; a second
 * one stops all further requests to the store (RateLimitedError). Network
 * errors get one retry after 2s; refused URLs, cancellation and the
 * request budget never retry. The fetch implementation is injectable so
 * tests run against local fixture servers.
 */
export class PoliteFetcher {
  private count = 0;
  private fetchFn: typeof fetch;
  private lanes = new Map<string, Lane>();
  private externalSlots = newLane(EXTERNAL_HOSTS_IN_PARALLEL, 0);
  private storeHost?: string;
  private strikes = 0;
  private stopped = false;
  /** Hard cap on requests sent (every hop and retry). */
  budget = Infinity;

  /**
   * @param minIntervalMs spacing between starts to one external host; the
   *   store's spacing is this divided by STORE_CONCURRENCY.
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
    private storeConcurrency: number = STORE_CONCURRENCY,
  ) {
    // Count every request that actually goes out — redirect hops and
    // retries included — and refuse any past the budget.
    this.fetchFn = (input, init) => {
      if (this.count >= this.budget) throw new BudgetExhaustedError();
      this.count++;
      return fetchFn(input, init);
    };
  }

  /** Requests sent so far (every hop and retry). */
  get requestCount(): number {
    return this.count;
  }

  /** The store rate-limited us twice; no more requests go to it. */
  get rateLimited(): boolean {
    return this.stopped;
  }

  /** robots.txt Crawl-delay: one request at a time, this far apart (capped). */
  setCrawlDelay(ms: number): void {
    if (!(ms > 0) || !this.storeHost) return;
    const lane = this.laneFor(this.storeHost);
    lane.max = 1;
    lane.intervalMs = Math.max(lane.intervalMs, Math.min(ms, MAX_WAIT_MS));
  }

  /** Current in-flight cap for the store (halved by rate limits). */
  get storeInFlightCap(): number {
    return this.storeHost ? this.laneFor(this.storeHost).max : this.storeConcurrency;
  }

  private laneFor(host: string): Lane {
    let lane = this.lanes.get(host);
    if (!lane) {
      lane =
        host === this.storeHost
          ? newLane(this.storeConcurrency, Math.round(this.minIntervalMs / this.storeConcurrency))
          : newLane(1, this.minIntervalMs);
      this.lanes.set(host, lane);
    }
    return lane;
  }

  async fetch(url: string, init?: RequestInit): Promise<Response> {
    return (await this.fetchWithUrl(url, init)).res;
  }

  /** Like fetch, plus the URL the response finally came from (after redirects). */
  async fetchWithUrl(url: string, init?: RequestInit): Promise<{ res: Response; finalUrl: string }> {
    if (this.signal?.aborted) throw new CancelledError();
    let host: string;
    try {
      host = new URL(url).host;
    } catch {
      throw new BlockedUrlError("Not a valid URL.");
    }
    this.policy ??= crawlPolicy(new URL(url).origin);
    this.storeHost ??= host;
    const isStore = host === this.storeHost;

    for (let attempt = 0; ; attempt++) {
      if (isStore && this.stopped) throw new RateLimitedError();
      const result = await this.inLane(host, isStore, () => this.sendWithRetry(url, init));
      if (!isStore || !isRateLimit(result.res)) return result;

      // The store asked us to slow down: pause, halve, retry once.
      await result.res.body?.cancel().catch(() => {});
      this.strikes++;
      const lane = this.laneFor(host);
      lane.max = Math.max(1, Math.floor(lane.max / 2));
      lane.nextStartAt = Math.max(lane.nextStartAt, Date.now() + retryAfterMs(result.res.headers.get("retry-after")));
      if (this.strikes >= 2 || attempt >= 1) {
        this.stopped = this.strikes >= 2 || this.stopped;
        throw new RateLimitedError();
      }
    }
  }

  private async inLane<T>(host: string, isStore: boolean, run: () => Promise<T>): Promise<T> {
    const lane = this.laneFor(host);
    await acquire(lane, this.signal);
    try {
      if (!isStore) await acquire(this.externalSlots, this.signal);
      try {
        return await run();
      } finally {
        if (!isStore) release(this.externalSlots);
      }
    } finally {
      release(lane);
    }
  }

  private async sendWithRetry(url: string, init?: RequestInit): Promise<{ res: Response; finalUrl: string }> {
    try {
      return await this.send(url, init);
    } catch (err) {
      // A refused URL is a decision, not a glitch: never retry it.
      // Nor a cancelled audit, nor a spent budget.
      if (this.signal?.aborted) throw new CancelledError();
      if (err instanceof BlockedUrlError || err instanceof BudgetExhaustedError) throw err;
      // One retry after 2s (AGENT.md §9).
      await waitFor(2000, this.signal);
      return this.send(url, init);
    }
  }

  private send(url: string, init?: RequestInit): Promise<{ res: Response; finalUrl: string }> {
    return safeFetchWithUrl(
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

/** Markers of a bot-protection interstitial (Cloudflare, PerimeterX, DataDome, captchas). */
const CHALLENGE_MARKERS =
  /just a moment\.\.\.|attention required|checking your browser|cf-chl|challenge-platform|px-captcha|perimeterx|datadome|g-recaptcha|h-captcha|hcaptcha|verify you are (a )?human|are you a robot/i;

/**
 * Is this response a bot wall rather than the store's page? A challenge
 * page parsed as a product page would produce bogus findings ("missing
 * meta description", "no h1"), so it must never reach the checkers.
 */
export function isBotWall(res: Response, finalUrl: string, htmlHead: string): boolean {
  if (/challenge/i.test(res.headers.get("cf-mitigated") ?? "")) return true;
  let path = "";
  try {
    path = new URL(finalUrl).pathname;
  } catch {
    // keep ""
  }
  if (/^\/(challenge|checkpoint)\b/.test(path)) return true;
  return CHALLENGE_MARKERS.test(htmlHead);
}

/** Shopify sends visitors of a password-protected store to /password. */
function isPasswordPage(finalUrl: string): boolean {
  try {
    return new URL(finalUrl).pathname.replace(/\/+$/, "") === "/password";
  } catch {
    return false;
  }
}

/**
 * Fetch one page and parse it. On failure (after the fetcher's one
 * retry) returns an unreachable PageFacts so the audit continues
 * and records the failure as a finding instead of dying (AGENT.md §9).
 * When the store keeps us out (bot wall, 401/403, password page, rate
 * limit) or the budget ran out, the page is *skipped*, not unreachable:
 * shoppers aren't kept out, so it isn't a finding.
 */
export async function staticFetch(
  url: string,
  fetcher: PoliteFetcher,
  /** Sees the page's HTML once it's known to be a real store page (the live preview). */
  onHtml?: (html: string, finalUrl: string) => void,
): Promise<PageFacts> {
  let res: Response;
  let finalUrl: string;
  try {
    ({ res, finalUrl } = await fetcher.fetchWithUrl(url));
  } catch (err) {
    if (err instanceof RateLimitedError) return skippedFacts(url, "rate-limited");
    if (err instanceof BudgetExhaustedError) return skippedFacts(url, "budget");
    if (err instanceof CancelledError) throw err;
    return { ...unreachableFacts(url, err instanceof Error ? err.message : "fetch failed"), httpStatus: 0 };
  }
  if (isPasswordPage(finalUrl)) {
    await res.body?.cancel().catch(() => {});
    return skippedFacts(url, "password");
  }
  if (!res.ok) {
    // A small read is enough to recognise a challenge page.
    const head = res.status === 401 || res.status === 403 || res.status === 503 ? await readHead(res) : "";
    await res.body?.cancel().catch(() => {});
    if (res.status === 401 || res.status === 403 || isBotWall(res, finalUrl, head)) return skippedFacts(url, "bot-wall");
    return { ...unreachableFacts(url, `HTTP ${res.status}`), httpStatus: res.status };
  }
  const type = res.headers.get("content-type");
  if (type && !/text\/html|application\/xhtml/i.test(type)) {
    await res.body?.cancel().catch(() => {});
    return { ...unreachableFacts(url, `not an HTML page (${type.split(";")[0]})`), httpStatus: res.status };
  }
  const html = await readCapped(res, MAX_PAGE_BYTES);
  if (html === null) {
    return { ...unreachableFacts(url, `page too large (over ${MAX_PAGE_BYTES / 1024 / 1024} MB)`), httpStatus: res.status };
  }
  if (isBotWall(res, finalUrl, html.slice(0, 20_000))) return skippedFacts(url, "bot-wall");
  onHtml?.(html, finalUrl);
  return { ...parsePageFacts(html, url), httpStatus: res.status };
}

/** First ~16 KB of a body, for recognising challenge pages. */
async function readHead(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < 16_384) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    // whatever arrived is enough
  } finally {
    reader.cancel().catch(() => {});
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

export function skippedFacts(url: string, reason: SkipReason): PageFacts {
  return { ...unreachableFacts(url, reason), unreachable: false, fetchError: undefined, skipped: reason };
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
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      // Size unknown — checker skips the size rule for this image.
    }
  }
  return facts;
}

/** Statuses that mean "we were kept out", not "the link is broken". */
const NOT_A_VERDICT = new Set([401, 403, 429]);

/**
 * Check one link's status with HEAD (GET when the server doesn't do
 * HEAD). Returns null when there's no honest verdict: rate-limited,
 * refused by bot protection, or the budget ran out — an unchecked link
 * is never reported as broken. A 4xx/5xx or a network failure is broken.
 */
export async function checkLinkStatus(link: LinkFact, fetcher: PoliteFetcher): Promise<LinkFact | null> {
  try {
    let res = await fetcher.fetch(link.href, { method: "HEAD" });
    if (res.status === 405 || res.status === 501) {
      await res.body?.cancel().catch(() => {});
      res = await fetcher.fetch(link.href);
    }
    await res.body?.cancel().catch(() => {});
    if (NOT_A_VERDICT.has(res.status) || (res.status === 503 && res.headers.has("retry-after"))) return null;
    return { ...link, status: res.status, ok: res.ok };
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    if (err instanceof RateLimitedError || err instanceof BudgetExhaustedError) return null;
    return { ...link, status: 0, ok: false };
  }
}

/**
 * Check link statuses (HEAD, 10s timeout each). A 4xx/5xx or a
 * timeout is broken. External links are checked the same way but
 * reported as warnings, not errors, by the checker. Links with no
 * honest verdict are left out of the result.
 */
export async function checkLinkStatuses(
  links: LinkFact[],
  fetcher: PoliteFetcher,
): Promise<LinkFact[]> {
  const out: LinkFact[] = [];
  for (const link of links) {
    const r = await checkLinkStatus(link, fetcher);
    if (r) out.push(r);
  }
  return out;
}
