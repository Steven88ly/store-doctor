/**
 * Claim guard (AGENT.md §11, eval 5): the model may only talk about
 * issues the checkers actually found. The number guard can't catch
 * "Your checkout is broken" — no number in it — so this drops any
 * sentence that raises an issue topic no finding supports.
 *
 * Mechanical and deliberately strict: a topic is recognised by its
 * vocabulary, and it's "supported" only if some finding of the right
 * kind exists. A good sentence dropped by mistake costs nothing (the
 * card falls back to the checker's own text); an invented problem
 * shown to a merchant costs their trust.
 */

import type { Finding } from "./report";

interface Topic {
  /** Vocabulary that means the sentence is making a claim about this. */
  mentions: RegExp;
  /** Which findings can support such a claim. */
  supportedBy: (f: Finding) => boolean;
}

const title = (re: RegExp) => (f: Finding) => re.test(f.title);
const check = (...checks: Finding["check"][]) => (f: Finding) => checks.includes(f.check);
const any = (...ps: ((f: Finding) => boolean)[]) => (f: Finding) => ps.some((p) => p(f));

export const TOPICS: Record<string, Topic> = {
  checkout: {
    mentions: /\b(check ?out|payments?|pay\b|paying|cart|basket|add(ing)? (items |products )?to (the |their )?cart)\b/i,
    supportedBy: title(/cart|checkout/i),
  },
  shipping: {
    mentions: /\b(shipping|delivery|deliver(ed|s)?)\b/i,
    supportedBy: title(/shipping/i),
  },
  returns: {
    // Not "returns HTTP 404" — only the policy sense.
    mentions: /\b(refunds?|exchanges?|return(s)? (policy|policies|info|information|page)|no returns)\b/i,
    supportedBy: title(/return|refund/i),
  },
  reviews: {
    mentions: /\b(reviews|ratings|testimonials|social proof)\b/i,
    supportedBy: title(/review/i),
  },
  // Nothing in Store Doctor measures security: such claims are never supported.
  security: {
    mentions: /\b(secure|insecure|security|ssl|tls|https|certificates?|hack(ed|ers?|s)?|malware|phishing|fraud\w*|vulnerab\w*|breach\w*)\b/i,
    supportedBy: () => false,
  },
  speed: {
    mentions: /\b(slow\w*|speed|load(ing)? times?|loads? (fast|quickly)|performance|lcp|lag\w*|sluggish)\b/i,
    supportedBy: any(check("performance"), title(/oversized image|heavy page|png|width\/height/i)),
  },
  mobile: {
    mentions: /\b(mobile|phones?|smartphones?|tablets?)\b/i,
    supportedBy: any(check("mobile", "performance"), title(/oversized image|heavy page/i)),
  },
  search: {
    mentions: /\b(search|seo|google|rank(ing|ings|s)?|discoverab\w*)\b/i,
    supportedBy: check("meta", "schema", "structure", "images", "content"),
  },
  accessibility: {
    mentions: /\b(accessib\w*|screen[- ]readers?|blind|visually impaired|disabilit\w*)\b/i,
    supportedBy: any(check("accessibility", "structure"), title(/alt text/i)),
  },
  brokenLinks: {
    mentions: /\b(broken links?|dead[- ](links?|ends?|pages?)|404|links? (lead|point)\w* (to )?(nowhere|dead|a dead|broken|missing))/i,
    supportedBy: check("links"),
  },
  errors: {
    mentions: /\b(crash\w*|errors?|outages?|goes down|is down|fails? to load|not loading)\b/i,
    supportedBy: any(check("performance"), title(/failed to load|broken link/i)),
  },
  pricing: {
    mentions: /\b(prices?|pricing|out of stock|in stock|inventory|availability)\b/i,
    supportedBy: any(check("schema"), title(/price|availability/i)),
  },
};

/** The issue topics these findings can support. */
export function topicsCovered(findings: Finding[]): Set<string> {
  const out = new Set<string>();
  for (const [name, t] of Object.entries(TOPICS)) {
    if (findings.some(t.supportedBy)) out.add(name);
  }
  return out;
}

/** Topics a sentence makes claims about. */
export function topicsMentioned(sentence: string): string[] {
  return Object.entries(TOPICS)
    .filter(([, t]) => t.mentions.test(sentence))
    .map(([name]) => name);
}

/**
 * Drop every sentence that raises a topic the given findings don't
 * support. Pass all findings for the summary; pass only the finding
 * itself for its explanation.
 */
export function stripUnsupportedClaims(text: string, findings: Finding[]): { cleaned: string; dropped: string[] } {
  const covered = topicsCovered(findings);
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const s of text.split(/(?<=[.!?])\s+/)) {
    if (!s.trim()) continue;
    if (topicsMentioned(s).every((t) => covered.has(t))) kept.push(s);
    else dropped.push(s);
  }
  return { cleaned: kept.join(" ").trim(), dropped };
}
