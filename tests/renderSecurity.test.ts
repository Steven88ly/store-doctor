/**
 * Tier 2 render hardening (security pass, review N2). The render runs
 * the store's own JavaScript in Chromium, so: the Chromium sandbox
 * stays on, and every request the page makes (subresources, fetch,
 * XHR, redirects) goes through the same URL policy as the crawler —
 * a store's script can't probe internal services from our server.
 *
 * Chromium isn't installed in CI or on Vercel, so these test the
 * decisions; render.ts applies them via context.route().
 */

import { describe, it, expect, afterEach } from "vitest";
import { renderLaunchArgs, renderRequestAllowed, RENDER_CONTEXT_OPTIONS } from "../lib/render";

describe("renderLaunchArgs", () => {
  const saved = process.env.PLAYWRIGHT_NO_SANDBOX;
  afterEach(() => {
    if (saved === undefined) delete process.env.PLAYWRIGHT_NO_SANDBOX;
    else process.env.PLAYWRIGHT_NO_SANDBOX = saved;
  });

  it("keeps the Chromium sandbox on by default", () => {
    delete process.env.PLAYWRIGHT_NO_SANDBOX;
    expect(renderLaunchArgs()).not.toContain("--no-sandbox");
  });

  it("only drops it on explicit opt-in (containers that can't sandbox)", () => {
    process.env.PLAYWRIGHT_NO_SANDBOX = "1";
    expect(renderLaunchArgs()).toContain("--no-sandbox");
  });
});

describe("renderRequestAllowed", () => {
  const store = "https://shop.example";

  it.each([
    "https://shop.example/products/x",
    "https://cdn.shopify.com/s/files/hero.jpg",
    "https://www.google-analytics.com/collect",
    "data:image/png;base64,AAAA",
    "blob:https://shop.example/1234",
  ])("allows %s", (u) => {
    expect(renderRequestAllowed(u, store)).toBe(true);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1:9001/",
    "http://10.0.0.5:6379/x.png",
    "http://localhost:3000/api",
    "http://[::1]/",
    "http://metadata.google.internal/",
    "file:///etc/passwd",
    "chrome://settings",
  ])("blocks %s", (u) => {
    expect(renderRequestAllowed(u, store)).toBe(false);
  });

  it("blocks service workers (they could fetch outside page routing)", () => {
    expect(RENDER_CONTEXT_OPTIONS.serviceWorkers).toBe("block");
  });
});
