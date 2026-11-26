/**
 * Report tests (AGENT.md §3): severity rules and impact ranking.
 * Ranking is by estimated impact, not by count — a broken link on
 * a bestseller beats a missing alt tag on a blog image, and the
 * report says why in one line.
 */

import { describe, it, expect } from "vitest";
import {
  computeImpact,
  makeFinding,
  rankFindings,
  type Finding,
} from "../lib/report";

function finding(overrides: Partial<Finding> & { severity: Finding["severity"] }): Finding {
  return makeFinding({
    check: "links",
    title: "Test finding",
    detail: "Detail.",
    evidence: [{ url: "https://example.com/x", measured: "404", tier: 1 }],
    affectedUrls: ["https://example.com/x"],
    pageType: "product",
    linkedFromHomepage: false,
    ...overrides,
  });
}

describe("computeImpact", () => {
  it("scores critical above major above minor", () => {
    const c = computeImpact("critical", "product", 1, false);
    const m = computeImpact("major", "product", 1, false);
    const n = computeImpact("minor", "product", 1, false);
    expect(c.impact).toBeGreaterThan(m.impact);
    expect(m.impact).toBeGreaterThan(n.impact);
  });

  it("weights product pages above blog pages", () => {
    const product = computeImpact("major", "product", 1, false);
    const blog = computeImpact("major", "blog", 1, false);
    expect(product.impact).toBeGreaterThan(blog.impact);
    expect(product.impactReason).toContain("product page");
  });

  it("adds a bonus for pages linked from the homepage", () => {
    const linked = computeImpact("major", "product", 1, true);
    const unlinked = computeImpact("major", "product", 1, false);
    expect(linked.impact).toBe(unlinked.impact + 15);
    expect(linked.impactReason).toContain("linked from homepage");
  });

  it("adds a capped bonus for issues shared across pages", () => {
    const few = computeImpact("minor", "blog", 2, false);
    const many = computeImpact("minor", "blog", 30, false);
    expect(many.impact).toBeGreaterThan(few.impact);
    expect(many.impact - few.impact).toBeLessThanOrEqual(25);
  });
});

describe("rankFindings", () => {
  it("ranks a critical product finding above a minor blog finding", () => {
    const minorBlog = finding({
      severity: "minor",
      check: "images",
      title: "1 image missing alt text",
      pageType: "blog",
      affectedUrls: ["https://example.com/blogs/news"],
    });
    const criticalProduct = finding({
      severity: "critical",
      title: "Broken link: HTTP 404",
      pageType: "product",
      affectedUrls: ["https://example.com/products/blue-hoodie"],
      linkedFromHomepage: true,
    });
    const ranked = rankFindings([minorBlog, criticalProduct]);
    expect(ranked[0].id).toBe(criticalProduct.id);
    expect(ranked[1].id).toBe(minorBlog.id);
  });

  it("ranks a store-wide major issue above a single-page major issue", () => {
    const single = finding({
      severity: "major",
      title: "Missing meta description",
      pageType: "product",
      affectedUrls: ["https://example.com/products/a"],
    });
    const wide = finding({
      severity: "major",
      title: "30 pages share the same meta description",
      pageType: "product",
      affectedUrls: Array.from({ length: 30 }, (_, i) => `https://example.com/products/${i}`),
    });
    const ranked = rankFindings([single, wide]);
    expect(ranked[0].id).toBe(wide.id);
  });
});
