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

describe("browserEnv — the browser process never sees our secrets", () => {
  it("passes only an allowlist of system variables", async () => {
    const { browserEnv } = await import("../lib/render");
    const env = browserEnv({
      PATH: "/usr/bin",
      HOME: "/tmp",
      LD_LIBRARY_PATH: "/tmp/al2023/lib",
      FONTCONFIG_PATH: "/tmp/fonts",
      OPENAI_API_KEY: "sk-secret",
      VERCEL_OIDC_TOKEN: "eyJ.secret",
      AWS_SECRET_ACCESS_KEY: "x",
      SOMETHING_ELSE: "y",
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/tmp", LD_LIBRARY_PATH: "/tmp/al2023/lib", FONTCONFIG_PATH: "/tmp/fonts" });
  });
});

describe("launchPlan — where the sandbox may be off", () => {
  it("local: sandbox on, Playwright's own Chromium", async () => {
    const { launchPlan } = await import("../lib/render");
    expect(launchPlan({})).toEqual({ kind: "local", noSandbox: false });
  });

  it("Vercel without the explicit opt-in: refuses to launch (sandbox can't run there)", async () => {
    const { launchPlan } = await import("../lib/render");
    expect(launchPlan({ VERCEL: "1" })).toEqual({ kind: "unavailable", reason: "PLAYWRIGHT_NO_SANDBOX=1 isn't set on this deployment" });
  });

  it("Vercel with the opt-in: serverless Chromium, sandbox off", async () => {
    const { launchPlan } = await import("../lib/render");
    expect(launchPlan({ VERCEL: "1", PLAYWRIGHT_NO_SANDBOX: "1" })).toEqual({ kind: "serverless", noSandbox: true });
  });
});
