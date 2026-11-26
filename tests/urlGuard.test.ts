/**
 * URL guard tests (SSRF guard, rule 6): both API routes accept only
 * public http(s) store URLs.
 */

import { describe, it, expect } from "vitest";
import {
  parseStoreUrl,
  isPublicHostname,
  makeRateLimiter,
  assertResolvesPublic,
  makeHostLock,
  safeErrorLabel,
  rejectCrossSite,
} from "../lib/urlGuard";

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
    // review N3: gaps in the original list
    "localhost.",
    "shop.localhost.",
    "[::7f00:1]",
    "[64:ff9b::7f00:1]",
    "0.1.2.3",
    "100.64.0.1",
    "100.100.100.200",
    "198.18.0.1",
    "192.0.0.8",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "[fec0::1]",
    "[ff02::1]",
    "metadata.google.internal",
    "printer.local",
    "intranet",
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

describe("assertResolvesPublic — DNS rebinding guard (security pass, finding 2)", () => {
  const lookupTo = (...addresses: string[]) => async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  it("accepts a name that resolves only to public addresses", async () => {
    expect(await assertResolvesPublic("shop.example", lookupTo("23.227.38.65", "2620:127:f00f::1"))).toEqual({ ok: true });
  });

  it.each([["10.0.0.5"], ["127.0.0.1"], ["169.254.169.254"], ["::1"], ["fd12::1"], ["::ffff:192.168.0.1"]])(
    "rejects a public-looking name that resolves to %s",
    async (ip) => {
      const r = await assertResolvesPublic("evil-rebind.example", lookupTo("23.227.38.65", ip));
      expect(r).toEqual({ ok: false, error: "Only public store URLs can be audited." });
    },
  );

  it("reports a name that doesn't resolve", async () => {
    const r = await assertResolvesPublic("nope.invalid", async () => {
      throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    });
    expect(r).toEqual({ ok: false, error: "Couldn't find that store — check the URL." });
  });

  it("skips DNS for IP literals (already checked by the hostname rule)", async () => {
    let called = false;
    const r = await assertResolvesPublic("8.8.8.8", async () => {
      called = true;
      return [];
    });
    expect(r).toEqual({ ok: true });
    expect(called).toBe(false);
  });
});

describe("makeHostLock — one audit per store at a time (security pass, finding 4)", () => {
  it("refuses a second audit of the same host until the first releases", () => {
    const lock = makeHostLock();
    const release = lock.acquire("shop.example");
    expect(release).toBeTypeOf("function");
    expect(lock.acquire("SHOP.example")).toBeNull();
    expect(lock.acquire("other.example")).toBeTypeOf("function");
    release!();
    expect(lock.acquire("shop.example")).toBeTypeOf("function");
  });

  it("release is idempotent", () => {
    const lock = makeHostLock();
    const r1 = lock.acquire("a.example")!;
    r1();
    const r2 = lock.acquire("a.example")!;
    r1(); // a stale release must not free the new holder
    expect(lock.acquire("a.example")).toBeNull();
    r2();
  });
});

describe("safeErrorLabel — no store data in logs (security pass, finding 5)", () => {
  it("keeps only the error's class/code, never its message", () => {
    const err = new Error("failed to parse https://shop.example/products/secret-launch: <html>Unreleased</html>");
    const label = safeErrorLabel(err);
    expect(label).toBe("Error");
    expect(label).not.toContain("shop.example");
    expect(safeErrorLabel(Object.assign(new TypeError("x https://a.example"), { code: "ECONNRESET" }))).toBe(
      "TypeError ECONNRESET",
    );
    expect(safeErrorLabel("raw string with https://a.example")).toBe("non-Error throw");
  });
});

describe("rejectCrossSite — CSRF guard for the JSON APIs (review N6)", () => {
  const req = (headers: Record<string, string>) =>
    new Request("https://store-doctor.example/api/audit", { method: "POST", headers, body: "{}" });

  it("allows a same-origin JSON POST from the app", () => {
    expect(
      rejectCrossSite(
        req({ "content-type": "application/json", "sec-fetch-site": "same-origin", origin: "https://store-doctor.example", host: "store-doctor.example" }),
      ),
    ).toBeNull();
  });

  it("allows non-browser clients (no Origin / Sec-Fetch headers), e.g. curl", () => {
    expect(rejectCrossSite(req({ "content-type": "application/json" }))).toBeNull();
  });

  it("rejects a form-style text/plain POST (no CORS preflight) with 415", () => {
    expect(rejectCrossSite(req({ "content-type": "text/plain" }))?.status).toBe(415);
  });

  it("rejects a cross-site browser request with 403", () => {
    expect(rejectCrossSite(req({ "content-type": "application/json", "sec-fetch-site": "cross-site" }))?.status).toBe(403);
    expect(
      rejectCrossSite(req({ "content-type": "application/json", origin: "https://evil.example", host: "store-doctor.example" }))?.status,
    ).toBe(403);
  });
});

describe("makeRateLimiter memory (review N9)", () => {
  it("forgets keys whose window has passed", () => {
    let now = 0;
    const limited = makeRateLimiter(2, 1000, () => now);
    for (let i = 0; i < 100; i++) limited(`ip-${i}`);
    expect(limited.size()).toBe(100);
    now = 5000;
    limited("fresh");
    expect(limited.size()).toBe(1);
  });
});
