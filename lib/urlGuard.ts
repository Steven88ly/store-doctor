/**
 * Shared HTTP-boundary guards for the API routes (rule 6): public
 * http(s) URLs only (SSRF guard — the app must never be usable to
 * probe internal services) and a per-key rate limit.
 *
 * Known limit, documented in the README threat model: the check is
 * on the hostname, not the resolved IP, so a public name that
 * resolves to a private address (DNS rebinding) is not caught here.
 */

export function isPublicHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost")) return false;
  if (h === "0.0.0.0" || h === "::" || h === "::1") return false;
  // Private / loopback / link-local IPv4 ranges.
  if (/^(10|127)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  // IPv6: unique-local (fc00::/7), link-local (fe80::/10), IPv4-mapped.
  if (h.includes(":")) {
    if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("::ffff:")) return false;
  }
  return true;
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
  return function limited(key: string): boolean {
    const t = now();
    const recent = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return true;
    }
    recent.push(t);
    hits.set(key, recent);
    return false;
  };
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}
