/**
 * Tier 2 with a real Chromium (PLAN.md Phase 2). Skipped automatically
 * when no browser is installed, so CI without Chromium stays green —
 * that path is the "degrades gracefully" case, covered elsewhere.
 *
 * Runs against the locally served demo store, which plants two issues
 * only a real browser can see: a broken reviews script throwing a JS
 * error on the canvas tote, and a fixed-width promo banner that
 * overflows a phone screen on /collections/camp.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoStore, PLANTED } from "../demo-store/build.mjs";
import { startStaticServer } from "../demo-store/serve.mjs";
import { openRenderer, chromiumAvailable, MOBILE_SCREENSHOT_MAX_BYTES, type RenderFacts } from "../lib/render";
import { runAudit, type AuditReport } from "../lib/orchestrator";

const hasChromium = await chromiumAvailable();

describe.skipIf(!hasChromium)("Tier 2 render — real Chromium on the demo store", () => {
  let dir = "";
  let base = "";
  let close: () => Promise<void> = async () => {};
  const renders = new Map<string, RenderFacts>();
  let report: AuditReport;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "render-"));
    const s = await startStaticServer(dir, 0);
    base = s.baseUrl;
    close = s.close;
    buildDemoStore(dir, base);
    const r = await openRenderer(base);
    try {
      for (const p of ["/", PLANTED.jsErrorPage, PLANTED.overflowPage, "/products/flannel-shirt"]) {
        renders.set(p, await r.render(`${base}${p === "/" ? "" : p}`));
      }
    } finally {
      await r.close();
    }
    report = await runAudit(base, { fetchFn: fetch, minIntervalMs: 0, callModel: null });
  }, 180_000);

  afterAll(async () => {
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("measures real performance numbers", () => {
    const home = renders.get("/")!;
    expect(home.available).toBe(true);
    expect(typeof home.lcpMs).toBe("number");
    expect(typeof home.cls).toBe("number");
    expect(home.pageWeightBytes).toBeGreaterThan(0);
  });

  it("catches the planted JS error, and only there", () => {
    expect(renders.get(PLANTED.jsErrorPage)!.consoleErrors.join(" ")).toMatch(/ReviewsWidget|TypeError/);
    expect(renders.get("/products/flannel-shirt")!.consoleErrors).toEqual([]);
  });

  it("catches the planted mobile overflow at 390px, and only there", () => {
    expect(renders.get(PLANTED.overflowPage)!.mobileOverflow).toBe(true);
    expect(renders.get("/")!.mobileOverflow).toBe(false);
  });

  it("measures tap targets on the phone layout, ignoring inline text links", () => {
    // The demo's nav/buttons are 48px; the product description has an inline link.
    expect(renders.get("/products/flannel-shirt")!.smallTapTargets).toEqual([]);
  });

  it("captures a size-capped JPEG mobile screenshot", () => {
    const shot = renders.get(PLANTED.overflowPage)!.mobileScreenshot ?? "";
    expect(shot.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(Buffer.from(shot.split(",")[1], "base64").length).toBeLessThanOrEqual(MOBILE_SCREENSHOT_MAX_BYTES);
  });

  it("full audit: Tier 2 findings appear with screenshots; the broken link stays #1", () => {
    expect(report.renderAvailable).toBe(true);
    const js = report.findings.find((f) => f.title === "JavaScript error on the page");
    const overflow = report.findings.find((f) => f.title === "Page overflows on mobile");
    expect(js?.affectedUrls).toEqual([`${base}${PLANTED.jsErrorPage}`]);
    expect(overflow?.affectedUrls).toEqual([`${base}${PLANTED.overflowPage}`]);
    expect(report.findings[0].title).toBe("Broken link: HTTP 404");
    const summary = report.renders.find((r) => r.url === `${base}${PLANTED.overflowPage}`);
    expect(summary?.mobileScreenshot?.startsWith("data:image/jpeg")).toBe(true);
    expect(report.renders.some((r) => typeof r.lcpMs === "number")).toBe(true);
  });

  it("full audit: no Tier 2 noise beyond the planted issues", () => {
    const tier2 = report.findings.filter((f) => f.evidence.some((e) => e.tier === 2));
    const titles = [...new Set(tier2.map((f) => f.title))].sort();
    expect(titles).toEqual(["JavaScript error on the page", "Page overflows on mobile"]);
  });
});
