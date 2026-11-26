/**
 * Schema checker (AGENT.md §3): product pages need valid JSON-LD
 * Product structured data — price, availability, image — or search
 * engines can't show rich results (price, stock) for them. A
 * product page with no Product schema at all is major; a schema
 * missing its Offer/price is major; missing availability or image
 * is minor.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

export function schemaChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable || page.pageType !== "product") continue;
    const s = page.productSchema;
    if (!s.hasProduct) {
      findings.push(
        makeFinding({
          check: "schema",
          severity: "major",
          title: "No Product structured data",
          detail: `No JSON-LD Product schema on this product page, so search engines cannot show price or stock in results. Rich results are free traffic this page is leaving on the table.`,
          evidence: [{ url: page.url, measured: "no Product node in JSON-LD", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
      continue;
    }
    if (!s.hasPrice) {
      findings.push(
        makeFinding({
          check: "schema",
          severity: "major",
          title: "Product schema missing price",
          detail: `The Product schema exists but has no Offer/price, so the price will not appear in search results.`,
          evidence: [{ url: page.url, measured: "Product schema without Offer/price", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }
    if (!s.hasAvailability) {
      findings.push(
        makeFinding({
          check: "schema",
          severity: "minor",
          title: "Product schema missing availability",
          detail: `The Product schema has no availability, so search results cannot show "in stock".`,
          evidence: [{ url: page.url, measured: "Product schema without availability", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }
    if (!s.hasImage) {
      findings.push(
        makeFinding({
          check: "schema",
          severity: "minor",
          title: "Product schema missing image",
          detail: `The Product schema has no image, so the product cannot appear in image-rich results.`,
          evidence: [{ url: page.url, measured: "Product schema without image", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }
  }

  return findings;
}
