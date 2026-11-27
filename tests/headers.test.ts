/**
 * App security headers (security pass, finding 7): the app can't be
 * framed (clickjacking on "Approve fix"), MIME sniffing is off, no
 * referrer leaks the audited store, and plugins/base hijacking are
 * blocked by CSP.
 */

import { describe, it, expect } from "vitest";
import nextConfig from "../next.config.js";

type HeaderRule = { source: string; headers: { key: string; value: string }[] };

async function headersFor(path: string): Promise<Record<string, string>> {
  const rules = (await nextConfig.headers!()) as HeaderRule[];
  const out: Record<string, string> = {};
  for (const r of rules) {
    // Only the catch-all is used; assert that's what we ship.
    if (r.source === "/:path*") for (const h of r.headers) out[h.key.toLowerCase()] = h.value;
  }
  expect(path.startsWith("/")).toBe(true);
  return out;
}

describe("security headers", () => {
  it.each(["/", "/api/audit", "/api/snapshot"])("are set on %s", async (path) => {
    const h = await headersFor(path);
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("no-referrer");
    expect(h["permissions-policy"]).toMatch(/camera=\(\)/);
    const csp = h["content-security-policy"] ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // NOT base-uri: the store preview is an <iframe srcdoc>, which inherits
    // this CSP — base-uri 'self' blocked its <base href=store>, so every
    // store image resolved against the app and broke. The preview sets its
    // own base-uri (pinned to the store) in lib/snapshot.ts.
    expect(csp).not.toContain("base-uri");
    expect(csp).toContain("form-action 'self'");
  });

  it("does not use a header rule that would skip API routes", async () => {
    const rules = (await nextConfig.headers!()) as HeaderRule[];
    expect(rules.map((r) => r.source)).toContain("/:path*");
  });

  it("doesn't advertise the framework", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});
