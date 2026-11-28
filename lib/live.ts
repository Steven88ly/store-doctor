/**
 * Live audit events: what the merchant watches while the audit runs —
 * the page being read (a sanitized preview with pins), issues as they
 * are found, the real browser's phone screenshots, and the agents'
 * plans and tool calls. Streamed as NDJSON lines next to the progress
 * events (lib/auditStream.ts).
 *
 * Previews are built from the HTML the crawl already downloaded (no
 * extra request to the store), with the same sanitizer and iframe
 * sandbox as /api/snapshot. Issues found mid-crawl come only from
 * checkers that are sound on a single page; anything that needs the
 * whole store (links, shipping info, duplicates) waits for the full run.
 */

import type { PageFacts } from "./crawl";
import type { Finding, Severity } from "./report";
import { locateMarks, sanitizeSnapshot } from "./snapshot";
import { metaChecker } from "./checkers/meta";
import { imageChecker } from "./checkers/image";
import { contentChecker } from "./checkers/content";
import { schemaChecker } from "./checkers/schema";
import { structureChecker } from "./checkers/structure";
import { a11yChecker } from "./checkers/a11y";
import { mobileChecker } from "./checkers/mobile";

/** Sanitized previews bigger than this aren't streamed (the stream stays light). */
export const LIVE_PREVIEW_MAX_BYTES = 300 * 1024;
/** At most one page preview this often, so each one is on screen long enough to see. */
export const LIVE_PREVIEW_INTERVAL_MS = 1200;
export const LIVE_MAX_FINDINGS = 80;

export interface LiveFinding {
  id: string;
  severity: Severity;
  check: Finding["check"];
  title: string;
  /** The page it was found on. */
  page: string;
}

export interface LiveMark {
  n: number;
  severity: Severity;
  title: string;
}

export type LiveEvent =
  | { type: "page"; url: string; html: string; marks: LiveMark[]; pageLevel: number[]; reason: "reading" | "found" }
  | { type: "findings"; mode: "add" | "replace"; stage: "crawl" | "tier1"; findings: LiveFinding[] }
  | { type: "shot"; url: string; image: string }
  | { type: "plan"; wave: 1 | 2; by: "lead-agent" | "code"; agents: { skill: string; label: string; findings: string[] }[] }
  | { type: "agent"; wave: 1 | 2; skill: string; label: string; tool: string; ok: boolean; evidence: string };

/** Findings that are sound from one page alone (no links, no store-wide checks). */
export function singlePageFindings(page: PageFacts): Finding[] {
  const one = [page];
  return [
    ...metaChecker(one),
    ...imageChecker(one),
    ...contentChecker(one),
    ...schemaChecker(one),
    ...structureChecker(one),
    ...a11yChecker(one, new Map()),
    ...mobileChecker(one, new Map()),
  ];
}

export function toLive(f: Finding): LiveFinding {
  return {
    id: f.id,
    severity: f.severity,
    check: f.check,
    title: f.title.slice(0, 160),
    page: f.evidence[0]?.url || f.affectedUrls[0] || "",
  };
}

/**
 * A sanitized preview of one page with its findings pinned, or null if
 * it can't be built or is too big to stream. Pins are numbered 1..n
 * within this preview only (the report renumbers by rank at the end).
 */
export function buildPreview(
  html: string,
  finalUrl: string,
  pageUrl: string,
  findings: Finding[],
  reason: "reading" | "found",
): Extract<LiveEvent, { type: "page" }> | null {
  try {
    const clean = sanitizeSnapshot(html, finalUrl);
    const own = findings.filter((f) => f.evidence.some((e) => e.url === pageUrl) || f.affectedUrls.includes(pageUrl)).slice(0, 30);
    const marks = own.map((f, i) => ({ n: i + 1, severity: f.severity, title: f.title.slice(0, 120), selector: f.evidence.find((e) => e.url === pageUrl)?.selector ?? f.evidence[0]?.selector }));
    const located = locateMarks(clean, pageUrl, marks.map(({ n, selector }) => ({ n, selector })));
    if (Buffer.byteLength(located.html, "utf8") > LIVE_PREVIEW_MAX_BYTES) return null;
    return {
      type: "page",
      url: pageUrl,
      html: located.html,
      marks: marks.map(({ n, severity, title }) => ({ n, severity, title })),
      pageLevel: located.pageLevel,
      reason,
    };
  } catch {
    return null;
  }
}
