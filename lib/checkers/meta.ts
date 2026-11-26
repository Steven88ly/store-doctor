/**
 * Meta checker (AGENT.md §3): title length (30–60 chars), meta
 * description present (120–160 chars), duplicate meta descriptions
 * across pages. All thresholds are explicit rules in code.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

const TITLE_MIN = 30;
const TITLE_MAX = 60;
const META_MIN = 120;
const META_MAX = 160;

export function metaChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) continue;
    const linked = page.linkedFromHomepage;
    if (!page.title) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "major",
          title: "Missing page title",
          detail: `The page has no <title>. Search results will show the URL instead of a readable title.`,
          evidence: [{ url: page.url, measured: "no <title> element", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
        }),
      );
    } else if (page.title.length < TITLE_MIN) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "minor",
          title: "Page title too short",
          detail: `Title is ${page.title.length} characters — under the ${TITLE_MIN}-character minimum. Short titles waste the space search results give you.`,
          evidence: [{ url: page.url, measured: `${page.title.length} characters`, tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
        }),
      );
    } else if (page.title.length > TITLE_MAX) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "minor",
          title: "Page title too long",
          detail: `Title is ${page.title.length} characters — over the ${TITLE_MAX}-character display limit. Search results will truncate it.`,
          evidence: [{ url: page.url, measured: `${page.title.length} characters`, tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
        }),
      );
    }

    if (!page.metaDescription) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "major",
          title: "Missing meta description",
          detail: `No meta description. Search results will show a random snippet of page text instead of a written summary.`,
          evidence: [{ url: page.url, measured: "no meta description", tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "meta-description",
        }),
      );
    } else if (page.metaDescription.length < META_MIN) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "minor",
          title: "Meta description too short",
          detail: `Meta description is ${page.metaDescription.length} characters — under the ${META_MIN}-character minimum.`,
          evidence: [{ url: page.url, measured: `${page.metaDescription.length} characters`, tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "meta-description",
        }),
      );
    } else if (page.metaDescription.length > META_MAX) {
      findings.push(
        makeFinding({
          check: "meta",
          severity: "minor",
          title: "Meta description too long",
          detail: `Meta description is ${page.metaDescription.length} characters — over the ${META_MAX}-character display limit. Search results will truncate it.`,
          evidence: [{ url: page.url, measured: `${page.metaDescription.length} characters`, tier: 1 }],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "meta-description",
        }),
      );
    }
  }

  // Duplicate meta descriptions across pages — one finding, all URLs.
  const byMeta = new Map<string, PageFacts[]>();
  for (const page of pages) {
    if (page.unreachable || !page.metaDescription) continue;
    const list = byMeta.get(page.metaDescription) ?? [];
    list.push(page);
    byMeta.set(page.metaDescription, list);
  }
  for (const [meta, dupes] of byMeta) {
    if (dupes.length < 2) continue;
    const productDupes = dupes.filter((p) => p.pageType === "product");
    const worst = productDupes[0] ?? dupes[0];
    findings.push(
      makeFinding({
        check: "meta",
        severity: "major",
        title: `${dupes.length} pages share the same meta description`,
        detail: `Identical meta descriptions make pages compete with each other in search results. Each page needs its own summary.`,
        evidence: dupes.slice(0, 3).map((p) => ({
          url: p.url,
          measured: `"${meta.slice(0, 60)}${meta.length > 60 ? "…" : ""}"`,
          tier: 1 as const,
        })),
        affectedUrls: dupes.map((p) => p.url),
        pageType: worst.pageType,
        linkedFromHomepage: dupes.some((p) => p.linkedFromHomepage),
      }),
    );
  }

  return findings;
}
