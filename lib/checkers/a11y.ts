/**
 * Accessibility checker (AGENT.md §3): form controls without
 * labels and buttons with no accessible text (measured from the
 * static HTML), plus images without alt text in the rendered DOM
 * (the Tier 2 pass catches images that apps inject after load,
 * which Tier 1 never sees). Contrast is deliberately not faked
 * here: computing real contrast needs the rendered styles, which
 * is a Prompt 4 wiring task — this checker only reports what it
 * can actually measure.
 */

import type { PageFacts } from "../crawl";
import type { RenderFacts } from "../render";
import { makeFinding, type Finding } from "../report";

export function a11yChecker(
  pages: PageFacts[],
  renders: Map<string, RenderFacts>,
): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) continue;

    if (page.unlabeledInputs > 0) {
      findings.push(
        makeFinding({
          check: "accessibility",
          severity: "major",
          title: `${page.unlabeledInputs} form field${page.unlabeledInputs > 1 ? "s" : ""} with no label`,
          detail: `Form fields without a <label> are unusable for screen-reader users — they hear "edit text" with no idea what the field is for. A placeholder is not a label.`,
          evidence: [
            {
              url: page.url,
              measured: `${page.unlabeledInputs} unlabeled input${page.unlabeledInputs > 1 ? "s" : ""}`,
              tier: 1,
            },
          ],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }

    if (page.emptyButtons > 0) {
      findings.push(
        makeFinding({
          check: "accessibility",
          severity: "minor",
          title: `${page.emptyButtons} button${page.emptyButtons > 1 ? "s" : ""} with no accessible text`,
          detail: `Buttons with no text and no aria-label are announced as just "button" — visitors using a screen reader cannot tell what they do.`,
          evidence: [
            {
              url: page.url,
              measured: `${page.emptyButtons} empty button${page.emptyButtons > 1 ? "s" : ""}`,
              tier: 1,
            },
          ],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }
  }

  for (const [url, render] of renders) {
    if (!render.available) continue;
    const page = pages.find((p) => p.url === url);
    const pageType = page?.pageType ?? "page";

    // Only images the static crawl never saw (injected by the theme or an
    // app). Ones Tier 1 already reported would be duplicate findings.
    const base = (src: string) => src.split("?")[0].split("/").pop() ?? src;
    const seenByTier1 = new Set((page?.images ?? []).map((img) => base(img.src)));
    const renderedMissingAlt = render.renderedImages.filter(
      (img) => (img.alt === null || img.alt.trim() === "") && !seenByTier1.has(base(img.src)),
    );
    if (renderedMissingAlt.length > 0) {
      findings.push(
        makeFinding({
          check: "accessibility",
          severity: "minor",
          title: `${renderedMissingAlt.length} rendered image${renderedMissingAlt.length > 1 ? "s" : ""} missing alt text`,
          detail: `These images appear in the rendered page (injected by the theme or an app, so the static crawl never saw them) with no alt text. Screen-reader users get nothing for them.`,
          evidence: renderedMissingAlt.slice(0, 3).map((img) => ({
            url,
            selector: `img[src="${img.src.split("/").pop() ?? img.src}"]`,
            measured: "no alt attribute in rendered DOM",
            tier: 2 as const,
          })),
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
          fixKind: "alt-text",
        }),
      );
    }
  }

  return findings;
}
