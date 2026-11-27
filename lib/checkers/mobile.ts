/**
 * Mobile checker (AGENT.md §3): runs on Tier 2 render facts plus
 * one static fact (the viewport meta tag). Horizontal overflow at
 * 390px is major — the page is literally wider than the phone.
 * Tap targets under 48px and body text under 12px are minor.
 * No viewport meta tag at all is major: the page isn't even
 * trying to be mobile-friendly.
 */

import type { PageFacts } from "../crawl";
import type { RenderFacts } from "../render";
import { makeFinding, type Finding } from "../report";

export function mobileChecker(
  pages: PageFacts[],
  renders: Map<string, RenderFacts>,
): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) continue;
    if (!page.viewportMeta) {
      findings.push(
        makeFinding({
          check: "mobile",
          severity: "major",
          title: "No viewport meta tag",
          detail: `The page has no viewport meta tag, so phones render it at desktop width and visitors have to pinch-zoom.`,
          evidence: [{ url: page.url, measured: "no <meta name=\"viewport\">", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }
  }

  for (const [url, render] of renders) {
    if (!render.available) continue;
    const pageType = pages.find((p) => p.url === url)?.pageType ?? "page";

    if (render.mobileOverflow) {
      findings.push(
        makeFinding({
          check: "mobile",
          severity: "major",
          title: "Page overflows on mobile",
          detail: `At 390px wide the page is wider than the screen — visitors have to scroll sideways. Usually an oversized image or a fixed-width element.`,
          evidence: [{ url, measured: "horizontal overflow at 390px", tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    // One finding per page (not per link): a theme with small nav links
    // would otherwise bury the report in near-identical cards.
    const targets = render.smallTapTargets;
    if (targets.length > 0) {
      findings.push(
        makeFinding({
          check: "mobile",
          severity: "minor",
          title: targets.length === 1 ? "1 tap target under 48px" : `${targets.length} tap targets under 48px`,
          detail: `Links or buttons on the phone layout are shorter than the 48px minimum — easy to miss, and easy to tap the wrong thing.`,
          evidence: targets.slice(0, 3).map((t) => ({ url, selector: t.selector, measured: `${t.heightPx}px tall`, tier: 2 as const })),
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.smallText) {
      findings.push(
        makeFinding({
          check: "mobile",
          severity: "minor",
          title: "Body text under 12px",
          detail: `Body text renders under 12px, which is hard to read on a phone without zooming.`,
          evidence: [{ url, measured: "body font-size < 12px", tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }
  }

  return findings;
}
