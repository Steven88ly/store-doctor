/**
 * URL guard tests (SSRF guard, rule 6): both API routes accept only
 * public http(s) store URLs.
 */

import { describe, it, expect } from "vitest";
import { parseStoreUrl, isPublicHostname, makeRateLimiter } from "../lib/urlGuard";

describe("isPublicHostname", () => {
  it.each([
    "localhost",
    "shop.localhost",
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "0.0.0.0",
    "[::1]",
    "::1",
    "[fd00::1]",
    "[fe80::1]",
    "[::ffff:127.0.0.1]",
  ])("rejects %s", (h) => {
    expect(isPublicHostname(h)).toBe(false);
  });

  it.each(["demo-store-psi-nine.vercel.app", "example.myshopify.com", "172.32.0.1", "8.8.8.8"])(
    "accepts %s",
    (h) => {
      expect(isPublicHostname(h)).toBe(true);
    },
  );
});

describe("parseStoreUrl", () => {
  it("returns the parsed URL for a public https store", () => {
    const r = parseStoreUrl("  https://example.myshopify.com/products/x ");
    expect(r.ok && r.url.href).toBe("https://example.myshopify.com/products/x");
  });

  it.each([
    [42, 'Missing "url" field.'],
    ["", 'Missing "url" field.'],
    ["not a url", "Not a valid URL."],
    ["ftp://example.com", "Only http(s) store URLs can be audited."],
    ["http://127.0.0.1:4321", "Only public store URLs can be audited."],
    ["http://user:pw@example.com", "Store URLs can't contain credentials."],
  ])("rejects %s", (input, error) => {
    const r = parseStoreUrl(input);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toBe(error);
  });
});

describe("makeRateLimiter", () => {
  it("allows max hits per window per key, then blocks", () => {
    let now = 0;
    const limited = makeRateLimiter(2, 1000, () => now);
    expect(limited("a")).toBe(false);
    expect(limited("a")).toBe(false);
    expect(limited("a")).toBe(true);
    expect(limited("b")).toBe(false);
    now = 1001;
    expect(limited("a")).toBe(false);
  });
});
