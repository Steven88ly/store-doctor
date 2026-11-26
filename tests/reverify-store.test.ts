/**
 * Re-verify against the real demo store (the demo's closing loop):
 * audit the broken store, the merchant publishes the fixed version,
 * Re-verify re-crawls only the affected page and proves the broken
 * link is gone — while an issue the merchant didn't fix stays open.
 * Before the fix, the same re-check must say "still there": a
 * re-verify that always says "fixed" would be worse than none.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoStore, PLANTED } from "../demo-store/build.mjs";
import { startStaticServer } from "../demo-store/serve.mjs";
import { runAudit, type AuditReport } from "../lib/orchestrator";
import { reverifyOnStore } from "../lib/reverify";

let dir = "";
let base = "";
let close: () => Promise<void> = async () => {};
let report: AuditReport;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "reverify-store-"));
  const s = await startStaticServer(dir, 0);
  base = s.baseUrl;
  close = s.close;
  buildDemoStore(dir, base);
  report = await runAudit(base, { fetchFn: fetch, minIntervalMs: 0, skipRender: true, callModel: null });
}, 60_000);

afterAll(async () => {
  await close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const brokenLink = () => report.findings.find((f) => f.title === "Broken link: HTTP 404")!;
const missingMeta = () => report.findings.find((f) => f.title === "Missing meta description")!;
const opts = () => ({ storeUrl: base, fetchFn: fetch, minIntervalMs: 0 });

describe("reverifyOnStore — demo store", () => {
  it("before the merchant fixes anything, the broken link is still there", async () => {
    const [r] = await reverifyOnStore([brokenLink()], opts());
    expect(r.outcome).toBe("still-there");
    expect(r.evidence?.[0].measured).toBe("HTTP 404");
  });

  it("after the merchant publishes the fix, the broken link is verified fixed; the unfixed meta stays open", async () => {
    buildDemoStore(dir, base, { fixed: true });
    const results = await reverifyOnStore([brokenLink(), missingMeta()], opts());
    const byId = new Map(results.map((r) => [r.findingId, r]));
    expect(byId.get(brokenLink().id)?.outcome).toBe("fixed");
    expect(byId.get(missingMeta().id)?.outcome).toBe("still-there");
    buildDemoStore(dir, base); // reset for any later test
  });

  it("re-crawls only the affected page and its links — a handful of requests, not a full audit", async () => {
    let n = 0;
    const counting: typeof fetch = (u, i) => {
      n++;
      return fetch(u, i);
    };
    await reverifyOnStore([brokenLink()], { storeUrl: base, fetchFn: counting, minIntervalMs: 0 });
    expect(n).toBeLessThan(25);
  });

  it("refuses findings whose pages aren't on the audited store", async () => {
    const f = { ...brokenLink(), affectedUrls: ["http://169.254.169.254/latest"], evidence: [] };
    const [r] = await reverifyOnStore([f], opts());
    expect(r.outcome).toBe("unverified");
  });
});

describe("demo store — fixed variant", () => {
  it("only the planted broken link changes", () => {
    const fixedDir = fs.mkdtempSync(path.join(os.tmpdir(), "fixed-"));
    buildDemoStore(fixedDir, "https://shop.example", { fixed: true });
    const beanie = fs.readFileSync(path.join(fixedDir, "products/wool-beanie.html"), "utf8");
    expect(beanie).not.toContain(PLANTED.brokenLinkTarget);
    expect(beanie).toContain('href="/products/wool-scarf"');
    const tote = fs.readFileSync(path.join(fixedDir, "products/canvas-tote.html"), "utf8");
    expect(tote).not.toContain('name="description"'); // still unfixed
    fs.rmSync(fixedDir, { recursive: true, force: true });
  });
});
