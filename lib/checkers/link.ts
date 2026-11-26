/**
 * Link checker (AGENT.md §3): every internal link must resolve.
 * A broken link on a product page is critical — a visitor who
 * clicks and lands on a 404 is a lost sale. A dead external link
 * is a warning (minor), not an error: the merchant doesn't control
 * the other end. Unreachable pages found during the crawl are also
 * reported here, since a page that won't load is a broken link the
 * merchant can't see.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

export function linkChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) {
      findings.push(
        makeFinding({
          check: "links",
          severity: "critical",
          title: "Page failed to load",
          detail: `The crawler could not load this page (${page.fetchError ?? "unknown error"}). If visitors hit the same failure, the page is effectively down.`,
          evidence: [{ url: page.url, measured: page.fetchError ?? "fetch failed", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
      continue;
    }

    const brokenInternal = page.links.filter(
      (l) => l.internal && l.ok === false,
    );
    for (const link of brokenInternal) {
      findings.push(
        makeFinding({
          check: "links",
          severity: page.pageType === "product" ? "critical" : "major",
          title: `Broken link: ${link.status === 0 ? "unreachable" : `HTTP ${link.status}`}`,
          detail: `"${link.text || link.href}" points to a page that does not load. Visitors who follow it hit a dead end.`,
          evidence: [
            {
              url: page.url,
              selector: `a[href="${link.href}"]`,
              measured: link.status === 0 ? "request failed" : `HTTP ${link.status}`,
              tier: 1,
            },
          ],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: page.linkedFromHomepage,
        }),
      );
    }

    const brokenExternal = page.links.filter(
      (l) => !l.internal && l.ok === false,
    );
    for (const link of brokenExternal) {
      findings.push(
        makeFinding({
          check: "links",
          severity: "minor",
          title: `Dead external link: ${link.status === 0 ? "unreachable" : `HTTP ${link.status}`}`,
          detail: `An outbound link to ${new URL(link.href).hostname} no longer resolves. It doesn't break the store, but it looks unmaintained.`,
          evidence: [
            {
              url: page.url,
              selector: `a[href="${link.href}"]`,
              measured: link.status === 0 ? "request failed" : `HTTP ${link.status}`,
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
