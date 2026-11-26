/**
 * Structure checker (AGENT.md §3): exactly one h1 per page, and
 * headings in order (no skipped levels). Two h1s confuse search
 * engines about what the page is about; a jump from h1 to h3
 * confuses screen readers. No h1 at all on a product page is major.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

export function structureChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) continue;
    const h1s = page.headings.filter((h) => h.level === 1);

    if (h1s.length === 0) {
      findings.push(
        makeFinding({
          check: "structure",
          severity: page.pageType === "product" ? "major" : "minor",
          title: "No h1 heading",
          detail: `The page has no h1. Search engines and screen readers use the h1 to understand what the page is about.`,
          evidence: [{ url: page.url, measured: "0 h1 elements", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    } else if (h1s.length > 1) {
      findings.push(
        makeFinding({
          check: "structure",
          severity: "major",
          title: `${h1s.length} h1 headings on one page`,
          detail: `A page should have exactly one h1. Multiple h1s split the page's topic — "${h1s[0].text.slice(0, 60)}" vs "${h1s[1].text.slice(0, 60)}".`,
          evidence: h1s.slice(0, 3).map((h) => ({
            url: page.url,
            selector: "h1",
            measured: `"${h.text.slice(0, 60)}"`,
            tier: 1 as const,
          })),
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }

    // Skipped heading levels: h1 followed directly by h3, etc.
    let prev = 0;
    let skipped = false;
    for (const h of page.headings) {
      if (prev > 0 && h.level > prev + 1) {
        skipped = true;
        break;
      }
      prev = h.level;
    }
    if (skipped) {
      findings.push(
        makeFinding({
          check: "structure",
          severity: "minor",
          title: "Skipped heading level",
          detail: `Headings jump a level (e.g. h1 straight to h3). Screen-reader users navigate by headings, and a skipped level breaks that map.`,
          evidence: [
            {
              url: page.url,
              measured: page.headings.map((h) => `h${h.level}`).join(" → ").slice(0, 80),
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

  return findings;
}
