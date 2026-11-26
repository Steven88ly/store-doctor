/**
 * Re-verification (AGENT.md §5): after a fix is approved, the
 * agent re-crawls the affected pages and confirms the finding is
 * gone — or re-opens it. A fix that can't be verified is reported
 * as unverified, never as done. This is the closed loop that turns
 * a report into a result.
 */

import type { PageFacts } from "./crawl";
import { runAllCheckers } from "./checkers/index";
import type { RenderFacts } from "./render";
import type { Finding } from "./report";

export type Refetch = (url: string) => Promise<PageFacts>;

export interface ReverifyResult {
  findingId: string;
  /** True when the finding no longer appears after re-crawling. */
  fixed: boolean;
  /** What the re-check found, in plain language. */
  note: string;
}

/**
 * Re-check a set of findings. For each finding, re-fetch its
 * affected URLs, re-run the checkers, and see whether a finding
 * with the same check still appears on any of those URLs.
 * The render map is optional — without Tier 2, perf/mobile/a11y
 * findings are reported as unverifiable rather than fixed.
 */
export async function reverifyFindings(
  findings: Finding[],
  refetch: Refetch,
  renders?: Map<string, RenderFacts>,
): Promise<ReverifyResult[]> {
  const results: ReverifyResult[] = [];

  for (const finding of findings) {
    const pages: PageFacts[] = [];
    for (const url of finding.affectedUrls) {
      try {
        pages.push(await refetch(url));
      } catch {
        // A page that won't re-fetch keeps the finding open.
        results.push({
          findingId: finding.id,
          fixed: false,
          note: `Could not re-fetch ${url} — finding stays open.`,
        });
        continue;
      }
    }

    const fresh = runAllCheckers(pages, renders ?? new Map());
    const stillThere = fresh.some(
      (f) =>
        f.check === finding.check &&
        f.affectedUrls.some((u) => finding.affectedUrls.includes(u)),
    );
    results.push({
      findingId: finding.id,
      fixed: !stillThere,
      note: stillThere
        ? "Re-check still finds this issue — finding re-opened."
        : "Re-check confirms the issue is gone.",
    });
  }

  return results;
}

/** Apply re-verify results to findings in place (status update). */
export function applyReverifyResults(
  findings: Finding[],
  results: ReverifyResult[],
): Finding[] {
  const byId = new Map(results.map((r) => [r.findingId, r]));
  return findings.map((f) => {
    const r = byId.get(f.id);
    if (!r) return f;
    return {
      ...f,
      status: r.fixed ? "fixed-verified" : "reopened",
    };
  });
}
