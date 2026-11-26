/**
 * Content checker (AGENT.md §3): product descriptions under 50
 * words are thin — they don't sell the product and they don't rank.
 * No description at all on a product page is major. Identical
 * descriptions across products are one finding with all the URLs:
 * copy-paste descriptions make pages compete with each other.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

export const THIN_DESCRIPTION_WORDS = 50;

export function wordCountOf(text: string | null): number {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function contentChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable || page.pageType !== "product") continue;
    const words = wordCountOf(page.descriptionText);
    if (!page.descriptionText || words === 0) {
      findings.push(
        makeFinding({
          check: "content",
          severity: "major",
          title: "Product page has no description",
          detail: `A product with no description gives visitors nothing to buy into and search engines nothing to rank.`,
          evidence: [{ url: page.url, measured: "0 words", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
          fixKind: "description",
        }),
      );
    } else if (words < THIN_DESCRIPTION_WORDS) {
      findings.push(
        makeFinding({
          check: "content",
          severity: "minor",
          title: `Thin product description: ${words} words`,
          detail: `Descriptions under ${THIN_DESCRIPTION_WORDS} words rarely convince a visitor or rank in search. This one is ${words} words.`,
          evidence: [{ url: page.url, measured: `${words} words`, tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
          fixKind: "description",
        }),
      );
    }
  }

  // Duplicate descriptions across product pages.
  const byDesc = new Map<string, PageFacts[]>();
  for (const page of pages) {
    if (page.unreachable || page.pageType !== "product" || !page.descriptionText) continue;
    const key = page.descriptionText.trim().toLowerCase();
    if (wordCountOf(page.descriptionText) < 5) continue;
    const list = byDesc.get(key) ?? [];
    list.push(page);
    byDesc.set(key, list);
  }
  for (const [desc, dupes] of byDesc) {
    if (dupes.length < 2) continue;
    findings.push(
      makeFinding({
        check: "content",
        severity: "major",
        title: `${dupes.length} products share an identical description`,
        detail: `Copy-paste descriptions tell visitors nothing about what makes each product different, and search engines treat the pages as duplicates.`,
        evidence: dupes.slice(0, 3).map((p) => ({
          url: p.url,
          measured: `"${desc.slice(0, 50)}${desc.length > 50 ? "…" : ""}"`,
          tier: 1 as const,
        })),
        affectedUrls: dupes.map((p) => p.url),
        pageType: "product",
        linkedFromHomepage: dupes.some((p) => p.linkedFromHomepage),
        fixKind: "description",
      }),
    );
  }

  return findings;
}
