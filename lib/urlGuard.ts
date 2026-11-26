/**
 * Shared HTTP-boundary guards for the API routes (rule 6): public
 * http(s) URLs only (SSRF guard — the app must never be usable to
 * probe internal services) and a per-key rate limit.
 *
 * Resolved IPs are checked too (assertResolvesPublic) at each API
 * boundary. Residual gap, documented in the README: fetch resolves
 * again at connect time, so a record that flips in between isn't caught.
 */

import { isPublicHost } from "./ipRanges";

/** Public-store check for a hostname or IP (CIDR-based, see lib/ipRanges.ts). */
export function isPublicHostname(hostname: string): boolean {
  return isPublicHost(hostname);
}

export type ParsedStoreUrl = { ok: true; url: URL } | { ok: false; error: string };

export function parseStoreUrl(input: unknown): ParsedStoreUrl {
  if (typeof input !== "string" || !input.trim()) return { ok: false, error: 'Missing "url" field.' };
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return { ok: false, error: "Not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Only http(s) store URLs can be audited." };
  }
  if (url.username || url.password) return { ok: false, error: "Store URLs can't contain credentials." };
  if (!isPublicHostname(url.hostname)) return { ok: false, error: "Only public store URLs can be audited." };
  return { ok: true, url };
}

/** In-memory sliding-window limiter (fine for the demo; a real deploy wants Redis). */
export function makeRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  let lastSweep = 0;
  function limited(key: string): boolean {
    const t = now();
    // Sweep expired keys at most once per window, so the map can't grow
    // without bound under many distinct clients (review N9).
    if (t - lastSweep >= windowMs) {
      for (const [k, v] of hits) if (v.every((x) => x <= t - windowMs)) hits.delete(k);
      lastSweep = t;
    }
    const recent = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return true;
    }
    recent.push(t);
    hits.set(key, recent);
    return false;
  }
  return Object.assign(limited, { size: () => hits.size });
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

// ------------------------------------------------------------ safe fetch

/** Decides whether the server may request a URL. */
export type UrlPolicy = (url: URL) => boolean;

/** Only public http(s) URLs (the API boundary rule). */
export const publicOnly: UrlPolicy = (url) => parseStoreUrl(url.href).ok;

/**
 * The crawler's rule: the audited store's own origin (vetted at the
 * route boundary — and the only way tests can use a local fixture),
 * or any public URL. Never some other local or private service.
 */
export function crawlPolicy(storeOrigin: string): UrlPolicy {
  const origin = new URL(storeOrigin).origin;
  return (url) => url.origin === origin || publicOnly(url);
}

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

export const MAX_REDIRECTS = 3;

/**
 * fetch() with redirects followed by hand, every hop checked against
 * the policy BEFORE it is requested. fetch's own redirect following
 * would let a public URL bounce the server to 169.254.169.254.
 * Throws BlockedUrlError (never retry it) on a refused hop.
 */
export async function safeFetch(
  url: string,
  init: RequestInit,
  opts: { fetchFn?: typeof fetch; policy: UrlPolicy; maxRedirects?: number },
): Promise<Response> {
  return (await safeFetchWithUrl(url, init, opts)).res;
}

/** safeFetch, plus the URL that finally answered (for <base href>). */
export async function safeFetchWithUrl(
  url: string,
  init: RequestInit,
  opts: { fetchFn?: typeof fetch; policy: UrlPolicy; maxRedirects?: number },
): Promise<{ res: Response; finalUrl: string }> {
  const fetchFn = opts.fetchFn ?? fetch;
  const max = opts.maxRedirects ?? MAX_REDIRECTS;
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    throw new BlockedUrlError("Not a valid URL.");
  }
  for (let hop = 0; hop <= max; hop++) {
    if (!opts.policy(current)) {
      throw new BlockedUrlError(hop === 0 ? "URL not allowed." : "Redirect to a non-public address refused.");
    }
    const res = await fetchFn(current.href, { ...init, redirect: "manual" });
    if (res.status < 300 || res.status >= 400) return { res, finalUrl: current.href };
    const location = res.headers.get("location");
    if (!location) return { res, finalUrl: current.href };
    // Free the socket: the redirect body is never read.
    await res.body?.cancel().catch(() => {});
    try {
      current = new URL(location, current);
    } catch {
      throw new BlockedUrlError("Malformed redirect.");
    }
  }
  throw new BlockedUrlError("Too many redirects.");
}

// ------------------------------------------------------- DNS rebinding

export type LookupFn = (hostname: string) => Promise<{ address: string; family: number }[]>;

const defaultLookup: LookupFn = async (hostname) => {
  const dns = await import("node:dns");
  return dns.promises.lookup(hostname, { all: true, verbatim: true });
};

const isIpLiteral = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");

/**
 * A public-looking name can resolve to a private address (DNS
 * rebinding, or just a hostile record). Check every resolved address.
 * Residual gap, documented: fetch resolves again at connect time, so a
 * record that flips between this check and the request isn't caught.
 */
export async function assertResolvesPublic(
  hostname: string,
  lookup: LookupFn = defaultLookup,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const h = hostname.replace(/^\[|\]$/g, "");
  if (isIpLiteral(h)) return { ok: true }; // isPublicHostname already ruled on it
  let addresses: { address: string }[];
  try {
    addresses = await lookup(h);
  } catch {
    return { ok: false, error: "Couldn't find that store — check the URL." };
  }
  if (addresses.length === 0) return { ok: false, error: "Couldn't find that store — check the URL." };
  if (addresses.some((a) => !isPublicHostname(a.address))) {
    return { ok: false, error: "Only public store URLs can be audited." };
  }
  return { ok: true };
}

// ------------------------------------------------------ per-host lock

/**
 * One audit per store host at a time (politeness, rule 4): without it,
 * one client's 10 audits/minute could all crawl the same store at once.
 * In-memory, so per instance — documented in the README.
 */
export function makeHostLock() {
  const held = new Map<string, symbol>();
  return {
    acquire(host: string): (() => void) | null {
      const key = host.toLowerCase();
      if (held.has(key)) return null;
      const token = Symbol(key);
      held.set(key, token);
      return () => {
        if (held.get(key) === token) held.delete(key);
      };
    },
  };
}

// ------------------------------------------------------------ logging

/**
 * What may be logged about an error: its class and code only. Error
 * messages can carry store URLs and page content (rule 5: no store
 * data in logs).
 */
export function safeErrorLabel(err: unknown): string {
  if (!(err instanceof Error)) return "non-Error throw";
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? `${err.name} ${code}` : err.name;
}

// --------------------------------------------------------------- CSRF

/**
 * The JSON APIs only accept application/json (a cross-site form can't
 * send that without a CORS preflight, which we never grant) and refuse
 * browser requests that say they come from another site. Non-browser
 * clients send no Origin/Sec-Fetch-Site and are allowed (rate-limited
 * like everyone else).
 */
export function rejectCrossSite(req: Request): { status: number; error: string } | null {
  const type = req.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    return { status: 415, error: "Expected a JSON body (Content-Type: application/json)." };
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return { status: 403, error: "Cross-site requests aren't allowed." };
  }
  const origin = req.headers.get("origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return { status: 403, error: "Cross-site requests aren't allowed." };
    }
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
    if (originHost !== host) return { status: 403, error: "Cross-site requests aren't allowed." };
  }
  return null;
}
