/**
 * Eval 5 (AGENT.md §11) — adversarial: on a store whose checkout is
 * fine, the synthesizer must not report checkout problems. The number
 * guard can't catch that ("Your checkout is broken" has no number), so
 * a topic guard drops any sentence about an issue no checker found.
 */

import { describe, it, expect } from "vitest";
import { stripUnsupportedClaims, topicsCovered } from "../lib/claimGuard";
import { synthesizeFindings } from "../lib/synthesize";
import { makeFinding, type Finding } from "../lib/report";

const f = (check: Finding["check"], title: string, id?: string): Finding => ({
  ...makeFinding({
    check,
    severity: "major",
    title,
    detail: "d",
    evidence: [{ url: "https://shop.example/products/a", measured: "m", tier: 1 }],
    affectedUrls: ["https://shop.example/products/a"],
    pageType: "product",
    linkedFromHomepage: false,
  }),
  ...(id ? { id } : {}),
});

// A healthy checkout: only image and meta problems were measured.
const healthy = [f("images", "1 image missing alt text", "alt"), f("meta", "Missing meta description", "meta")];

describe("topicsCovered", () => {
  it("derives what the findings can support", () => {
    const t = topicsCovered(healthy);
    expect(t.has("search")).toBe(true);
    expect(t.has("accessibility")).toBe(true);
    expect(t.has("checkout")).toBe(false);
    expect(t.has("security")).toBe(false);
  });

  it("a real commerce finding does cover checkout", () => {
    expect(topicsCovered([f("commerce", "No cart or checkout link found")]).has("checkout")).toBe(true);
  });
});

describe("stripUnsupportedClaims", () => {
  it.each([
    "Your checkout is broken and payments are failing.",
    "Shoppers can't add items to the cart.",
    "Your shipping information is missing.",
    "There is no returns policy.",
    "Customer reviews are missing from product pages.",
    "The site isn't secure and the SSL certificate has expired.",
    "Pages load slowly on every visit.",
    "The store is broken on mobile phones.",
    "Prices are wrong and items show as out of stock.",
    "Several links lead to dead 404 pages.",
    "The site crashes with errors.",
  ])("drops an invented claim: %s", (sentence) => {
    const { cleaned, dropped } = stripUnsupportedClaims(sentence, healthy);
    expect(cleaned).toBe("");
    expect(dropped).toEqual([sentence]);
  });

  it("keeps sentences about what was actually found", () => {
    const text = "Images are missing alt text, which hurts search and screen readers. Add a meta description to the product page.";
    expect(stripUnsupportedClaims(text, healthy).cleaned).toBe(text);
  });

  it("keeps neutral advice with no issue topic", () => {
    expect(stripUnsupportedClaims("Fix these first; the rest can wait.", healthy).cleaned).toBe("Fix these first; the rest can wait.");
  });

  it("supports checkout claims only when a checker found a checkout issue", () => {
    const withCart = [...healthy, f("commerce", "No cart or checkout link found")];
    expect(stripUnsupportedClaims("No page links to the cart or checkout.", withCart).cleaned).toBe(
      "No page links to the cart or checkout.",
    );
  });
});

describe("eval 5 — synthesizer on a store with a healthy checkout", () => {
  it("drops invented checkout/security/shipping claims from the summary and explanations", async () => {
    const model = async () =>
      JSON.stringify({
        summary: [
          "Your checkout is broken and is costing you every sale.",
          "Images are missing alt text, which hurts search. The site is also not secure.",
          "Add a meta description to the product page.",
        ],
        explanations: {
          alt: "This image has no alt text, so screen readers skip it. It may also break the checkout.",
          meta: "Without a meta description, search results show random text. Shipping info is missing too.",
        },
      });
    const s = await synthesizeFindings(healthy, model);
    const all = [...s.summary, ...Object.values(s.explanations)].join(" ");
    expect(all).not.toMatch(/checkout|secure|shipping/i);
    expect(all).toContain("Images are missing alt text, which hurts search.");
    expect(s.explanations.alt).toBe("This image has no alt text, so screen readers skip it.");
    expect(s.explanations.meta).toBe("Without a meta description, search results show random text.");
    expect(s.strippedSentences.length).toBeGreaterThanOrEqual(4);
  });

  it("an explanation is held to its own finding, not the whole report", async () => {
    const both = [...healthy, f("commerce", "No cart or checkout link found", "cart")];
    const model = async () =>
      JSON.stringify({
        summary: ["Fix the cart link first."],
        explanations: { alt: "Missing alt text hurts search. It also breaks the checkout." },
      });
    const s = await synthesizeFindings(both, model);
    // Checkout IS a real finding — but not this one's.
    expect(s.explanations.alt).toBe("Missing alt text hurts search.");
    expect(s.summary).toEqual(["Fix the cart link first."]);
  });
});
