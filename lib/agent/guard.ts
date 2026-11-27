/**
 * Guard for agent text: the same number + claim guards as the
 * synthesizer, where tool results count as evidence too. A number is
 * allowed if a checker measured it *or* a tool returned it; an issue
 * topic is allowed if a finding *or* a successful tool step backs it.
 * Card references ("card 3", "#3") must name real cards.
 */

import { makeFinding, type Finding } from "../report";
import type { AgentStep } from "./loop";
import { stripUnverifiedNumbers } from "../synthesize";
import { stripUnsupportedClaims } from "../claimGuard";

/** The URL a link finding is about (from its a[href="…"] evidence), or null. */
export function linkTargetOf(f: Finding): string | null {
  for (const e of f.evidence) {
    const m = e.selector?.match(/^a\[href="([^"]+)"\]$/);
    if (m) return m[1];
  }
  return null;
}

const pathOf = (u: string) => {
  try {
    return new URL(u, "https://x.invalid").pathname.replace(/\/+$/, "") || "/";
  } catch {
    return u;
  }
};

/** "Fixed", "no longer broken", "works now"… — a claim that a problem is gone. */
export const RESOLVED_CLAIM =
  /\b(no longer (broken|failing|missing|an issue)|(is|are|been|now|was) (fixed|resolved|working)|works now|now works|loads (fine|correctly|successfully|now)|now loads|not broken( any ?more)?)\b/i;

/**
 * A "it's fixed" claim needs proof from a tool: a reverify that came back
 * fixed, or a live check of the *broken link's own target* returning OK —
 * not of the page the link sits on.
 */
export function resolutionProven(steps: AgentStep[], findings: Finding[]): boolean {
  const targets = new Set(findings.filter((f) => f.check === "links").map(linkTargetOf).filter((t): t is string => !!t).map(pathOf));
  return steps.some((s) => {
    if (!s.ok) return false;
    if (s.tool === "reverify") return /→ fixed$/.test(s.evidence);
    if (s.tool !== "check_link") return false;
    const url = (s.args as { url?: unknown } | null)?.url;
    return typeof url === "string" && targets.has(pathOf(url)) && /HTTP [23]\d\d/.test(s.evidence);
  });
}

const CHECKS = new Set(["meta", "images", "links", "content", "schema", "structure", "performance", "mobile", "commerce", "accessibility"]);

/** Successful tool steps as pseudo-findings, so the guards can see their facts. */
export function stepsAsFindings(steps: AgentStep[]): Finding[] {
  return steps
    .filter((s) => s.ok)
    .map((s) =>
      makeFinding({
        check: (CHECKS.has(s.check ?? "") ? s.check : "structure") as Finding["check"],
        severity: "minor",
        title: s.check === "links" && /HTTP [45]\d\d|request failed/.test(s.evidence) ? `Broken link (tool): ${s.evidence}` : `Tool: ${s.evidence}`,
        detail: s.evidence,
        evidence: [{ url: "", measured: s.evidence, tier: 1 }],
        affectedUrls: [],
        pageType: "page",
        linkedFromHomepage: false,
      }),
    );
}

export function guardText(
  text: string,
  findings: Finding[],
  steps: AgentStep[] = [],
  cardNumbers: Set<number> = new Set(),
): { cleaned: string; dropped: string[] } {
  const all = [...findings, ...stepsAsFindings(steps)];
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const s of sentences) {
    // "card 3" / "#3" for a real card isn't a statistic — mask it for the
    // number guard. A card number that doesn't exist stays and is caught.
    const masked = s.replace(/(card\s*|#)(\d+)/gi, (m, p: string, d: string) => (cardNumbers.has(Number(d)) ? `${p}N` : m));
    const numbers = stripUnverifiedNumbers(masked, all);
    const claims = stripUnsupportedClaims(numbers.cleaned, all);
    const unprovenFix = RESOLVED_CLAIM.test(s) && !resolutionProven(steps, findings);
    if (unprovenFix || numbers.dropped.length > 0 || claims.dropped.length > 0 || !claims.cleaned) dropped.push(s);
    else kept.push(s);
  }
  return { cleaned: kept.join(" ").trim(), dropped };
}
