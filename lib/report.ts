/**
 * Finding type, severity rules, and impact ranking (AGENT.md §3, §6).
 * Severity is computed from measurements by explicit rules in the
 * checkers — never by the model. Ranking is by estimated impact:
 * severity + page type + how many pages share the issue + whether
 * the page is linked from the homepage (a proxy for traffic).
 */

export type Severity = "critical" | "major" | "minor";

export type FindingCheck =
  | "meta"
  | "images"
  | "links"
  | "content"
  | "schema"
  | "structure"
  | "performance"
  | "mobile"
  | "commerce"
  | "accessibility";

export type PageType =
  | "home"
  | "product"
  | "collection"
  | "blog"
  | "cart"
  | "page";

export type FindingStatus =
  | "open"
  | "fixed-verified"
  | "fixed-unverified"
  | "reopened";

export type FixKind =
  | "alt-text"
  | "meta-description"
  | "description"
  | "image-compress"
  | null;

export interface FindingEvidence {
  /** The page the measurement was taken on. */
  url: string;
  /** CSS selector or element, when the checker knows it. */
  selector?: string;
  /** The measured value, in plain language: "1.8 MB", "404", "0 words". */
  measured: string;
  /** Which crawl tier produced it: 1 = static fetch, 2 = headless render. */
  tier: 1 | 2;
}

export interface Finding {
  id: string;
  check: FindingCheck;
  severity: Severity;
  title: string;
  detail: string;
  evidence: FindingEvidence[];
  /** Every URL the issue appears on (evidence shows the first 3). */
  affectedUrls: string[];
  pageType: PageType;
  /** Computed impact score — higher means fix it sooner. */
  impact: number;
  /** One line saying why this score, e.g. "critical + product page". */
  impactReason: string;
  fixKind: FixKind;
  status: FindingStatus;
}

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 100,
  major: 60,
  minor: 20,
};

/** Page-type weight: a product page outranks a blog post. */
export const PAGE_TYPE_WEIGHT: Record<PageType, number> = {
  product: 30,
  home: 25,
  cart: 25,
  collection: 20,
  page: 10,
  blog: 5,
};

export const HOMEPAGE_LINKED_BONUS = 15;
/** +5 per extra affected page, capped — a store-wide issue matters. */
export const PER_PAGE_BONUS = 5;
export const PER_PAGE_BONUS_CAP = 25;

/** Classify a store URL by its path. */
export function pageTypeOf(url: string): PageType {
  let path = "/";
  try {
    path = new URL(url).pathname;
  } catch {
    return "page";
  }
  if (path === "/" || path === "") return "home";
  if (path.startsWith("/products/")) return "product";
  if (path.startsWith("/collections/")) return "collection";
  if (path.startsWith("/blogs/")) return "blog";
  if (path.startsWith("/cart")) return "cart";
  return "page";
}

export function computeImpact(
  severity: Severity,
  pageType: PageType,
  affectedCount: number,
  linkedFromHomepage: boolean,
): { impact: number; impactReason: string } {
  const extraPages = Math.min(
    Math.max(affectedCount - 1, 0) * PER_PAGE_BONUS,
    PER_PAGE_BONUS_CAP,
  );
  const homepage = linkedFromHomepage ? HOMEPAGE_LINKED_BONUS : 0;
  const impact =
    SEVERITY_RANK[severity] +
    PAGE_TYPE_WEIGHT[pageType] +
    extraPages +
    homepage;
  const parts = [`${severity} (+${SEVERITY_RANK[severity]})`, `${pageType} page (+${PAGE_TYPE_WEIGHT[pageType]})`];
  if (affectedCount > 1) parts.push(`${affectedCount} pages (+${extraPages})`);
  if (linkedFromHomepage) parts.push(`linked from homepage (+${homepage})`);
  return { impact, impactReason: parts.join(", ") };
}

/** Rank findings by impact (highest first), ties broken by severity. */
export function rankFindings(findings: Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      b.impact - a.impact || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );
}

let findingCounter = 0;

/** Build a finding with its impact score computed from the inputs. */
export function makeFinding(input: {
  check: FindingCheck;
  severity: Severity;
  title: string;
  detail: string;
  evidence: FindingEvidence[];
  affectedUrls: string[];
  pageType: PageType;
  linkedFromHomepage: boolean;
  fixKind?: FixKind;
}): Finding {
  const { impact, impactReason } = computeImpact(
    input.severity,
    input.pageType,
    input.affectedUrls.length,
    input.linkedFromHomepage,
  );
  findingCounter += 1;
  return {
    id: `f${findingCounter}`,
    check: input.check,
    severity: input.severity,
    title: input.title,
    detail: input.detail,
    evidence: input.evidence,
    affectedUrls: input.affectedUrls,
    pageType: input.pageType,
    impact,
    impactReason,
    fixKind: input.fixKind ?? null,
    status: "open",
  };
}
