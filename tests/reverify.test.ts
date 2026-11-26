/**
 * Re-verify tests (AGENT.md §5): after a fix is approved, the
 * agent re-crawls the affected pages. A finding that no longer
 * appears is confirmed fixed; one that still appears is re-opened.
 * A fix that can't be verified is reported as unverified, never
 * as done.
 */

import { describe, it, expect } from "vitest";
import { reverifyFindings, applyReverifyResults } from "../lib/reverify";
import { parsePageFacts } from "../lib/crawl";
import { makeFinding, type Finding } from "../lib/report";
import { BLUE_HOODIE_HTML, RED_TEE_HTML } from "./fixtures";

const BASE = "http://127.0.0.1:1";

function finding(overrides: Partial<Finding>): Finding {
  return makeFinding({
    check: "meta",
    severity: "major",
    title: "Missing meta description",
    detail: "No meta description.",
    evidence: [{ url: `${BASE}/products/blue-hoodie`, measured: "no meta description", tier: 1 }],
    affectedUrls: [`${BASE}/products/blue-hoodie`],
    pageType: "product",
    linkedFromHomepage: false,
    ...overrides,
  });
}

describe("reverifyFindings", () => {
  it("confirms a fix when the re-crawl no longer finds the issue", async () => {
    const f = finding({});
    const results = await reverifyFindings(
      [f],
      async (url) => parsePageFacts(RED_TEE_HTML, url),
    );
    expect(results).toHaveLength(1);
    expect(results[0].fixed).toBe(true);
    expect(results[0].note).toContain("gone");
  });

  it("re-opens a finding when the re-crawl still finds it", async () => {
    const f = finding({});
    const results = await reverifyFindings(
      [f],
      async (url) => parsePageFacts(BLUE_HOODIE_HTML, url),
    );
    expect(results[0].fixed).toBe(false);
    expect(results[0].note).toContain("re-opened");
  });

  it("keeps a finding open when the page won't re-fetch", async () => {
    const f = finding({});
    const results = await reverifyFindings([f], async () => {
      throw new Error("network down");
    });
    expect(results[0].fixed).toBe(false);
    expect(results[0].note).toContain("Could not re-fetch");
  });
});

describe("applyReverifyResults", () => {
  it("marks confirmed fixes fixed-verified and the rest reopened", () => {
    const a = finding({ title: "Missing meta description" });
    const b = finding({ title: "Thin product description", check: "content" });
    const out = applyReverifyResults(
      [a, b],
      [
        { findingId: a.id, fixed: true, note: "gone" },
        { findingId: b.id, fixed: false, note: "still there" },
      ],
    );
    expect(out[0].status).toBe("fixed-verified");
    expect(out[1].status).toBe("reopened");
  });
});
