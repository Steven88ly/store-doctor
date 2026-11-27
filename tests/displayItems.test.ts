/**
 * Report grouping (SPEC.md §2 / eval 4): "30 missing-alt pages → one
 * finding with a count", not 30 cards. Findings arrive ranked; groups
 * (from the synthesizer's deterministic grouping) collapse into one
 * card at their best member's position, and card numbers follow.
 */

import { describe, it, expect } from "vitest";
import { buildDisplayItems } from "../app/components/displayItems";
import { makeFinding, type Finding } from "../lib/report";
import { groupFindings } from "../lib/synthesize";

const f = (id: string, check: Finding["check"], title: string, severity: Finding["severity"], page: string): Finding => ({
  ...makeFinding({
    check,
    severity,
    title,
    detail: "d",
    evidence: [{ url: `https://s.example${page}`, measured: "m", tier: 1 }],
    affectedUrls: [`https://s.example${page}`],
    pageType: "product",
    linkedFromHomepage: false,
  }),
  id,
});

const broken = f("broken", "links", "Broken link: HTTP 404", "critical", "/products/beanie");
const js = f("js", "performance", "JavaScript error on the page", "critical", "/products/tote");
const alts = Array.from({ length: 30 }, (_, i) =>
  f(`alt${i}`, "images", i === 3 ? "2 images missing alt text" : "1 image missing alt text", i === 29 ? "minor" : "major", `/products/p${i}`),
);
const meta = f("meta", "meta", "Missing meta description", "major", "/products/tote");
// Ranked order as the orchestrator returns it: alt findings interleave with others.
const ranked = [broken, js, alts[0], alts[1], meta, ...alts.slice(2)];

describe("buildDisplayItems", () => {
  const items = buildDisplayItems(ranked, groupFindings(ranked));

  it("collapses the 30 alt-text findings into one card", () => {
    expect(items).toHaveLength(4);
    const group = items.find((x) => x.kind === "group");
    expect(group?.kind === "group" && group.members).toHaveLength(30);
  });

  it("keeps rank order: the group sits where its best member was", () => {
    expect(items.map((x) => (x.kind === "group" ? "group" : x.finding.id))).toEqual(["broken", "js", "group", "meta"]);
    expect(items.map((x) => x.n)).toEqual([1, 2, 3, 4]);
  });

  it("titles the group without a per-page count, and uses its most severe member", () => {
    const group = items[2];
    expect(group.kind === "group" && group.title).toBe("Image missing alt text");
    expect(group.severity).toBe("major");
  });

  it("maps every finding to its card number (for pins)", () => {
    const numberOf = new Map(items.flatMap((x) => (x.kind === "group" ? x.members : [x.finding]).map((m) => [m.id, x.n] as const)));
    expect(numberOf.get("broken")).toBe(1);
    expect(numberOf.get("alt17")).toBe(3);
    expect(numberOf.get("meta")).toBe(4);
  });

  it("without groups, every finding is its own card", () => {
    expect(buildDisplayItems(ranked, undefined)).toHaveLength(ranked.length);
  });

  it("a 'group' of one stays a single card", () => {
    const single = buildDisplayItems([broken, meta], groupFindings([broken, meta]));
    expect(single.every((x) => x.kind === "single")).toBe(true);
  });
});
