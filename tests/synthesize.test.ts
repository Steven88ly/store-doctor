/**
 * Synthesizer tests (AGENT.md §4): grouping and the mechanical
 * number guard. The guard is the trust layer — a summary that cites
 * a number no checker measured must lose that sentence, even if
 * the model wrote it confidently.
 */

import { describe, it, expect } from "vitest";
import {
  groupFindings,
  measuredNumbers,
  stripUnverifiedNumbers,
  rawSynthesis,
  synthesizeFindings,
} from "../lib/synthesize";
import { makeFinding, type Finding } from "../lib/report";

function finding(overrides: Partial<Finding> & { id?: string }): Finding {
  return makeFinding({
    check: "images",
    severity: "minor",
    title: "1 image missing alt text",
    detail: "An image has no alt text.",
    evidence: [{ url: "https://example.com/products/a", measured: "no alt attribute", tier: 1 }],
    affectedUrls: ["https://example.com/products/a"],
    pageType: "product",
    linkedFromHomepage: false,
    ...overrides,
  });
}

describe("groupFindings", () => {
  it("groups 30 identical missing-alt findings into one group", () => {
    const findings = Array.from({ length: 30 }, (_, i) =>
      finding({
        title: "1 image missing alt text",
        affectedUrls: [`https://example.com/products/${i}`],
      }),
    );
    const groups = groupFindings(findings);
    expect(groups).toHaveLength(1);
    expect(groups[0].count).toBe(30);
    expect(groups[0].findingIds).toHaveLength(30);
    expect(groups[0].exampleUrls.length).toBeLessThanOrEqual(3);
  });

  it("keeps different issues in separate groups", () => {
    const findings = [
      finding({ title: "1 image missing alt text" }),
      finding({ title: "Missing meta description", check: "meta" }),
    ];
    expect(groupFindings(findings)).toHaveLength(2);
  });
});

describe("measuredNumbers + stripUnverifiedNumbers", () => {
  it("keeps numbers the checkers measured", () => {
    const f = finding({
      title: "Slow page: LCP 4.1s",
      detail: "LCP is 4.1s.",
      evidence: [{ url: "https://example.com/x", measured: "LCP 4.1s", tier: 2 }],
    });
    const { cleaned, dropped } = stripUnverifiedNumbers(
      "The page loads in 4.1s, which is slow.",
      [f],
    );
    expect(cleaned).toContain("4.1s");
    expect(dropped).toHaveLength(0);
  });

  it("strips a sentence citing an invented number", () => {
    const f = finding({
      title: "Slow page: LCP 4.1s",
      detail: "LCP is 4.1s.",
      evidence: [{ url: "https://example.com/x", measured: "LCP 4.1s", tier: 2 }],
    });
    const { cleaned, dropped } = stripUnverifiedNumbers(
      "The page loads in 4.1s. 47% of visitors leave before it loads. Fix the hero image first.",
      [f],
    );
    expect(cleaned).toContain("4.1s");
    expect(cleaned).not.toContain("47%");
    expect(cleaned).toContain("Fix the hero image first.");
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toContain("47%");
  });

  it("measuredNumbers collects from titles, details, and evidence", () => {
    const f = finding({
      title: "3 images missing alt text",
      detail: "Found on 2 pages.",
      evidence: [{ url: "https://example.com/x", measured: "2.0 MB", tier: 1 }],
    });
    const nums = measuredNumbers([f]);
    expect(nums.has("3")).toBe(true);
    expect(nums.has("2")).toBe(true);
    expect(nums.has("2.0")).toBe(true);
  });
});

describe("rawSynthesis", () => {
  it("produces a 3-line summary from checker findings alone", () => {
    const findings = [
      finding({ severity: "critical", title: "Broken link: HTTP 404", check: "links" }),
      finding({ severity: "major", title: "Missing meta description", check: "meta" }),
    ];
    const s = rawSynthesis(findings);
    expect(s.mode).toBe("raw");
    expect(s.summary).toHaveLength(3);
    expect(s.summary[0]).toContain("2 issues found: 1 critical, 1 major, 0 minor");
    expect(s.summary[1]).toContain("Broken link: HTTP 404");
  });
});

describe("synthesizeFindings", () => {
  it("guards the model's output through the number check", async () => {
    const f = finding({
      title: "Slow page: LCP 4.1s",
      detail: "LCP is 4.1s.",
      evidence: [{ url: "https://example.com/x", measured: "LCP 4.1s", tier: 2 }],
    });
    const callModel = async () =>
      JSON.stringify({
        summary: [
          "The page loads in 4.1s, which is slow.",
          "47% of visitors leave before it loads.",
          "Fix the hero image first.",
        ],
        explanations: { [f.id]: "The page is slow at 4.1s. 99% of shoppers hate waiting." },
      });
    const s = await synthesizeFindings([f], callModel);
    expect(s.mode).toBe("agent");
    expect(s.summary.join(" ")).not.toContain("47%");
    expect(s.summary.join(" ")).toContain("4.1s");
    expect(s.strippedSentences.length).toBeGreaterThan(0);
    expect(Object.values(s.explanations).join(" ")).not.toContain("99%");
  });

  it("falls back to raw mode when the model output is unparseable", async () => {
    const f = finding({});
    const s = await synthesizeFindings([f], async () => "not json at all");
    expect(s.mode).toBe("raw");
  });
});
