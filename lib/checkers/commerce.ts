/**
 * Commerce checker (AGENT.md §3): the checks only a store audit
 * has — shipping/returns info reachable from the storefront, a
 * cart/checkout path that exists, a favicon, and review content on
 * product pages. These are trust signals: a visitor who can't find
 * shipping info or a way to check out doesn't buy.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

function hasLinkTo(pages: PageFacts[], match: (href: string) => boolean): boolean {
  return pages.some((p) => p.links.some((l) => match(l.href)));
}

export function commerceChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];
  const reachable = pages.filter((p) => !p.unreachable);
  if (reachable.length === 0) return findings;

  const home = reachable.find((p) => p.pageType === "home") ?? reachable[0];

  const hasShipping = hasLinkTo(
    reachable,
    (href) => /shipping|delivery|policies\/shipping/i.test(href),
  );
  if (!hasShipping) {
    findings.push(
      makeFinding({
        check: "commerce",
        severity: "major",
        title: "No shipping info reachable from the storefront",
        detail: `No page links to shipping or delivery information. Shipping cost is the most common reason visitors abandon a purchase — hiding it costs sales.`,
        evidence: [{ url: home.url, measured: "no link to shipping/delivery info", tier: 1 }],
        affectedUrls: [home.url],
        pageType: "home",
        linkedFromHomepage: true,
      }),
    );
  }

  const hasReturns = hasLinkTo(
    reachable,
    (href) => /return|refund|policies\/refund/i.test(href),
  );
  if (!hasReturns) {
    findings.push(
      makeFinding({
        check: "commerce",
        severity: "minor",
        title: "No returns/refund info reachable",
        detail: `No page links to a returns or refund policy. Visitors who can't find it assume the worst.`,
        evidence: [{ url: home.url, measured: "no link to returns/refund info", tier: 1 }],
        affectedUrls: [home.url],
        pageType: "home",
        linkedFromHomepage: true,
      }),
    );
  }

  const hasCart = hasLinkTo(reachable, (href) => /\/cart(\?|$)/i.test(href) || /checkout/i.test(href));
  if (!hasCart) {
    findings.push(
      makeFinding({
        check: "commerce",
        severity: "major",
        title: "No cart or checkout link found",
        detail: `No page links to the cart or checkout. If visitors can't find the way to buy, the store can't sell.`,
        evidence: [{ url: home.url, measured: "no link to /cart or checkout", tier: 1 }],
        affectedUrls: [home.url],
        pageType: "home",
        linkedFromHomepage: true,
      }),
    );
  }

  const missingFavicon = reachable.filter((p) => !p.favicon);
  if (missingFavicon.length > 0 && missingFavicon.length === reachable.length) {
    findings.push(
      makeFinding({
        check: "commerce",
        severity: "minor",
        title: "No favicon",
        detail: `The store has no favicon. Tabs show a generic icon, which makes the store look unfinished and harder to find again.`,
        evidence: [{ url: home.url, measured: "no favicon link", tier: 1 }],
        affectedUrls: [home.url],
        pageType: "home",
        linkedFromHomepage: true,
      }),
    );
  }

  const products = reachable.filter((p) => p.pageType === "product");
  const withoutReviews = products.filter((p) => !/review/i.test(p.text));
  if (products.length > 0 && withoutReviews.length === products.length) {
    findings.push(
      makeFinding({
        check: "commerce",
        severity: "minor",
        title: "No review content on any product page",
        detail: `None of the crawled product pages show reviews. Reviews are the strongest trust signal on a product page — their absence costs conversions.`,
        evidence: products.slice(0, 3).map((p) => ({
          url: p.url,
          measured: "no review content",
          tier: 1 as const,
        })),
        affectedUrls: products.map((p) => p.url),
        pageType: "product",
        linkedFromHomepage: products.some((p) => p.linkedFromHomepage),
      }),
    );
  }

  return findings;
}
