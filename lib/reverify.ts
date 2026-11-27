/**
 * Re-verification (AGENT.md §5): the closed loop. After the merchant
 * changes their store, Store Doctor re-crawls only the affected pages,
 * re-runs the same checkers, and reports one of three outcomes:
 *
 *   fixed        — this specific issue is gone from the live page
 *   still-there  — it's still there (with fresh evidence): re-opened
 *   unverified   — we couldn't check (page unreachable, or a Tier 2
 *                  issue with no browser available). Never "done".
 *
 * Store Doctor never writes to the store. It only proves whether the
 * merchant's change worked — whether or not they used our draft.
 */

import { PoliteFetcher, checkLinkStatuses, resolveImageSizes, staticFetch, type PageFacts } from "./crawl";
import { runAllCheckers } from "./checkers/index";
import type { RenderFacts } from "./render";
import type { Finding } from "./report";
import { crawlPolicy } from "./urlGuard";

export type Refetch = (url: string) => Promise<PageFacts>;

export type ReverifyOutcome = "fixed" | "still-there" | "unverified";

export interface ReverifyResult {
  findingId: string;
  outcome: ReverifyOutcome;
  /** True only when the outcome is "fixed" (kept for older callers). */
  fixed: boolean;
  /** What the re-check found, in plain language. */
  note: string;
  /** Fresh evidence when the issue is still there. */
  evidence?: Finding["evidence"];
}

/** Same kind of issue: check + title with counts normalised ("3 images…" ≈ "1 image…"). */
const kindOf = (f: Pick<Finding, "check" | "title">) =>
  `${f.check}:${f.title.toLowerCase().replace(/\d+(\.\d+)?/g, "#").replace(/s\b/g, "")}`;

/** Evidence that points at an element ("a[href=…]", "img[src=…]") identifies the exact issue. */
const selectorsOf = (f: Finding) => new Set(f.evidence.map((e) => e.selector).filter((s): s is string => !!s));

/**
 * Is `fresh` the same issue as `original`? Same kind, on one of the
 * same pages, and — when the original pointed at specific elements —
 * at least one of the same elements. Fixing one broken link while
 * another stays broken verifies the first and leaves the second open.
 */
function sameIssue(original: Finding, fresh: Finding): boolean {
  if (fresh.check !== original.check) return false;
  if (!fresh.affectedUrls.some((u) => original.affectedUrls.includes(u))) return false;
  const want = selectorsOf(original);
  if (want.size > 0) {
    const got = selectorsOf(fresh);
    if ([...want].some((s) => got.has(s))) return true;
  }
  return kindOf(fresh) === kindOf(original) && (want.size === 0 || original.check !== "links");
}

const needsRender = (f: Finding) => f.evidence.some((e) => e.tier === 2);

/**
 * Re-check findings given a way to re-fetch a page as PageFacts (with
 * link statuses resolved — see reverifyOnStore). Renders are optional;
 * without them, Tier 2 findings are "unverified", never "fixed".
 */
export async function reverifyFindings(
  findings: Finding[],
  refetch: Refetch,
  renders?: Map<string, RenderFacts>,
): Promise<ReverifyResult[]> {
  const results: ReverifyResult[] = [];

  for (const finding of findings) {
    const result = (outcome: ReverifyOutcome, note: string, evidence?: Finding["evidence"]) =>
      results.push({ findingId: finding.id, outcome, fixed: outcome === "fixed", note, evidence });

    if (needsRender(finding) && !(renders && finding.affectedUrls.every((u) => renders.get(u)?.available))) {
      result("unverified", "This issue was measured in a real browser, which isn't available for the re-check — can't confirm it's fixed.");
      continue;
    }

    const pages: PageFacts[] = [];
    let unreachable: string | null = null;
    for (const url of finding.affectedUrls) {
      try {
        const facts = await refetch(url);
        // Skipped (bot wall, rate limit, password, budget) is never
        // "fixed": an empty page would pass every checker.
        if (facts.skipped || (facts.unreachable && finding.check !== "links")) {
          unreachable = url;
          break;
        }
        pages.push(facts);
      } catch {
        unreachable = url;
        break;
      }
    }
    if (unreachable) {
      result("unverified", `Could not re-fetch ${unreachable} — can't confirm the fix; the finding stays open.`);
      continue;
    }

    const fresh = runAllCheckers(pages, renders ?? new Map());
    const match = fresh.find((f) => sameIssue(finding, f));
    if (match) {
      result("still-there", "Re-check still finds this issue on the live page — re-opened.", match.evidence);
    } else {
      result("fixed", "Re-checked the live page: the issue is gone.");
    }
  }

  return results;
}

/** Re-verify budget: a few pages, their links and images — never a full audit. */
export const REVERIFY_MAX_PAGES = 5;
const REVERIFY_MAX_LINKS_PER_PAGE = 40;

/**
 * Re-verify against the live store: fetch each affected page through
 * the polite, policy-guarded fetcher (the audited store or public URLs
 * only, every redirect hop checked), resolve image sizes, and re-check
 * the page's internal links — the link checker needs fresh statuses,
 * or every broken link would look "fixed".
 */
export async function reverifyOnStore(
  findings: Finding[],
  opts: { storeUrl: string; fetchFn?: typeof fetch; minIntervalMs?: number; signal?: AbortSignal },
): Promise<ReverifyResult[]> {
  const origin = new URL(opts.storeUrl).origin;
  const fetcher = new PoliteFetcher(opts.fetchFn ?? fetch, opts.minIntervalMs ?? 1000, undefined, crawlPolicy(origin), opts.signal);

  // Findings must be about pages on the audited store.
  const onStore = (f: Finding) =>
    f.affectedUrls.length > 0 &&
    f.affectedUrls.length <= REVERIFY_MAX_PAGES &&
    f.affectedUrls.every((u) => {
      try {
        return new URL(u).origin === origin;
      } catch {
        return false;
      }
    });

  const cache = new Map<string, Promise<PageFacts>>();
  const refetch: Refetch = (url) => {
    let p = cache.get(url);
    if (!p) {
      p = (async () => {
        const facts = await staticFetch(url, fetcher);
        if (facts.unreachable || facts.skipped) return facts;
        await resolveImageSizes(facts, fetcher);
        const internal = facts.links.filter((l) => l.internal).slice(0, REVERIFY_MAX_LINKS_PER_PAGE);
        const checked = new Map((await checkLinkStatuses(internal, fetcher)).map((l) => [l.href, l]));
        for (const l of facts.links) {
          const c = checked.get(l.href);
          if (c) {
            l.status = c.status;
            l.ok = c.ok;
          }
        }
        return facts;
      })();
      cache.set(url, p);
    }
    return p;
  };

  const allowed = findings.filter(onStore);
  const results = await reverifyFindings(allowed, refetch);
  for (const f of findings) {
    if (!allowed.includes(f)) {
      results.push({
        findingId: f.id,
        outcome: "unverified",
        fixed: false,
        note: "That finding isn't about a page on the audited store — not re-checked.",
      });
    }
  }
  return results;
}

/** Apply re-verify results to findings (status update). Unverified is never "fixed-verified". */
export function applyReverifyResults(
  findings: Finding[],
  results: (Omit<ReverifyResult, "outcome"> & { outcome?: ReverifyOutcome })[],
): Finding[] {
  const byId = new Map(results.map((r) => [r.findingId, r]));
  return findings.map((f) => {
    const r = byId.get(f.id);
    if (!r) return f;
    const outcome = r.outcome ?? (r.fixed ? "fixed" : "still-there");
    const status = outcome === "fixed" ? "fixed-verified" : outcome === "unverified" ? "fixed-unverified" : "reopened";
    return { ...f, status };
  });
}
