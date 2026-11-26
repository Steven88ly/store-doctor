/**
 * Performance checker (AGENT.md §3): runs only on Tier 2 render
 * facts — these numbers are measured in Chromium, never guessed.
 * Thresholds are the standard web-vitals ones: LCP > 2.5s is a
 * fail, > 4s is major; CLS > 0.1 is major; TBT > 300ms is minor.
 * A console error on a product page is critical: something in the
 * page's own JavaScript is broken for real visitors.
 */

import type { RenderFacts } from "../render";
import { makeFinding, type Finding } from "../report";
import { formatBytes } from "./image";

export const LCP_MAJOR_MS = 4000;
export const LCP_MINOR_MS = 2500;
export const CLS_MAJOR = 0.1;
export const TBT_MINOR_MS = 300;
export const PAGE_WEIGHT_MINOR_BYTES = 3 * 1024 * 1024;
export const THIRD_PARTY_MINOR = 10;

export function perfChecker(
  renders: Map<string, RenderFacts>,
  pageTypeOf: (url: string) => import("../report").PageType,
): Finding[] {
  const findings: Finding[] = [];

  for (const [url, render] of renders) {
    if (!render.available) continue;
    const pageType = pageTypeOf(url);

    for (const err of render.consoleErrors) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: pageType === "product" ? "critical" : "major",
          title: "JavaScript error on the page",
          detail: `The page throws a JavaScript error in a real browser. Something in the theme or an app is broken for visitors.`,
          // Quoted: it's text the store's code produced, not a measurement
          // (the synthesizer's number guard ignores quoted store text).
          evidence: [{ url, measured: `"${err.slice(0, 120).replace(/"/g, "'")}"`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.lcpMs !== null && render.lcpMs > LCP_MAJOR_MS) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "major",
          title: `Slow page: LCP ${(render.lcpMs / 1000).toFixed(1)}s`,
          detail: `Largest Contentful Paint is ${(render.lcpMs / 1000).toFixed(1)}s — over the 4s line where visitors start leaving. The usual cause is a large hero image or a slow theme.`,
          evidence: [{ url, measured: `LCP ${(render.lcpMs / 1000).toFixed(1)}s`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    } else if (render.lcpMs !== null && render.lcpMs > LCP_MINOR_MS) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "minor",
          title: `LCP ${(render.lcpMs / 1000).toFixed(1)}s — over the 2.5s target`,
          detail: `Largest Contentful Paint is past the 2.5s "good" threshold. Not yet losing visitors, but worth fixing before it gets worse.`,
          evidence: [{ url, measured: `LCP ${(render.lcpMs / 1000).toFixed(1)}s`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.cls !== null && render.cls > CLS_MAJOR) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "major",
          title: `Layout shift: CLS ${render.cls}`,
          detail: `Cumulative Layout Shift is ${render.cls} — over the 0.1 limit. The page visibly jumps as it loads, which is how visitors end up clicking the wrong thing.`,
          evidence: [{ url, measured: `CLS ${render.cls}`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.tbtMs !== null && render.tbtMs > TBT_MINOR_MS) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "minor",
          title: `Page blocked for ${render.tbtMs}ms`,
          detail: `Total Blocking Time is ${render.tbtMs}ms — JavaScript is holding the main thread and the page feels unresponsive while it loads.`,
          evidence: [{ url, measured: `TBT ${render.tbtMs}ms`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.pageWeightBytes !== null && render.pageWeightBytes > PAGE_WEIGHT_MINOR_BYTES) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "minor",
          title: `Heavy page: ${formatBytes(render.pageWeightBytes)}`,
          detail: `The page transfers ${formatBytes(render.pageWeightBytes)} — over the 3 MB line. Most of it is usually images; compressing them is the fastest win.`,
          evidence: [{ url, measured: formatBytes(render.pageWeightBytes), tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }

    if (render.thirdPartyScriptCount !== null && render.thirdPartyScriptCount > THIRD_PARTY_MINOR) {
      findings.push(
        makeFinding({
          check: "performance",
          severity: "minor",
          title: `${render.thirdPartyScriptCount} third-party scripts`,
          detail: `More than ${THIRD_PARTY_MINOR} third-party scripts (apps, trackers, chat widgets) load on this page. Each one is a dependency that can slow the page or break it.`,
          evidence: [{ url, measured: `${render.thirdPartyScriptCount} third-party scripts`, tier: 2 }],
          affectedUrls: [url],
          pageType,
          linkedFromHomepage: false,
        }),
      );
    }
  }

  return findings;
}
