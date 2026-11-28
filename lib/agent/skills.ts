/**
 * Agent skills: each specialist agent in the audit swarm is one skill —
 * a specialty, the findings it owns, how to investigate them, the
 * read-only tools it may use, and its caps. The lead agent
 * (lib/agent/swarm.ts) assigns findings to skills; every skill runs as
 * its own bounded agent loop, in parallel with the others.
 *
 * Skills only decide *what to look at*. Facts still come from tools
 * (code), and every note passes the evidence guard.
 */

import type { Finding } from "../report";
import type { AgentLimits } from "./loop";

export interface AgentSkill {
  name: string;
  /** For people (UI): "Broken-link agent". */
  label: string;
  /** For the lead agent: what this specialist is good at. */
  description: string;
  /** The findings this skill may investigate. */
  owns: (f: Finding) => boolean;
  /** Skill-specific method, appended to the shared rules. */
  instructions: string;
  /** Tool names from lib/agent/tools.ts this agent may call. */
  tools: string[];
  limits: AgentLimits;
  /** At most this many findings per run (each gets a note at most). */
  maxFindings: number;
}

const isJsError = (f: Finding) => f.check === "performance" && /javascript error/i.test(f.title);
const isLoadFailure = (f: Finding) => f.check === "links" && /failed to load/i.test(f.title);

const LIMITS = { maxSteps: 6, maxNetworkCalls: 4, deadlineMs: 20_000, toolTimeoutMs: 8_000 };

/** In priority order: a finding belongs to the first skill that owns it. */
export const SKILLS: AgentSkill[] = [
  {
    name: "page-health",
    label: "Page-health agent",
    description: "Pages that fail to load and JavaScript errors: re-checks the page and reads what is on it (scripts, links).",
    owns: (f) => isJsError(f) || isLoadFailure(f),
    instructions: `- A page that failed to load: follow_redirects and check_link on that same page, to tell whether it is still down, redirects somewhere, or recovered.
- A JavaScript error: page_facts on that page and name the third-party scripts that are on it (a fact from the tool). Never say which script caused the error unless a tool result shows it; say which ones to check first.`,
    tools: ["page_facts", "check_link", "follow_redirects"],
    limits: LIMITS,
    maxFindings: 2,
  },
  {
    name: "broken-links",
    label: "Broken-link agent",
    description: "Broken internal and dead external links: re-checks the link target live and finds the page it probably meant.",
    owns: (f) => f.check === "links" && !isLoadFailure(f),
    instructions: `- Always do both: check_link the finding's linkTarget (the broken URL, not the page it sits on), and search_pages with words from the link text for the page it probably meant.
- Recommend search_pages' bestMatch by its title and path (e.g. /products/x), never a full URL — one page, not a list, unless it plainly doesn't fit. follow_redirects only if useful.`,
    tools: ["check_link", "search_pages", "follow_redirects"],
    limits: LIMITS,
    maxFindings: 2,
  },
  {
    name: "seo-content",
    label: "SEO & content agent",
    description: "Titles, meta descriptions, product copy, structured data, headings: reads the affected page to say what is there now.",
    owns: (f) => ["meta", "content", "schema", "structure"].includes(f.check),
    instructions: `- page_facts on the affected page: say what it has now (its title, h1, meta description), so the owner knows exactly what to rewrite.
- For a store-wide issue (shared descriptions, missing schema), read one affected page; don't read them all.`,
    tools: ["page_facts", "search_pages"],
    limits: LIMITS,
    maxFindings: 2,
  },
  {
    name: "speed-mobile",
    label: "Speed & mobile agent",
    description: "Slow, heavy or shifting pages, mobile layout and image weight: reads the page's scripts and images for the likely culprit.",
    owns: (f) => ["performance", "mobile", "images"].includes(f.check) && !isJsError(f),
    instructions: `- page_facts on the affected page: report the third-party scripts and image counts it lists — facts the owner can act on (remove an app, compress images).
- Never invent a cause or a saving; tie the note to what the tool returned.`,
    tools: ["page_facts"],
    limits: LIMITS,
    maxFindings: 2,
  },
  {
    name: "trust-access",
    label: "Trust & accessibility agent",
    description: "Missing shipping/returns/cart info, reviews, favicons, unlabeled fields and buttons: searches the store for what exists.",
    owns: (f) => ["commerce", "accessibility"].includes(f.check),
    instructions: `- Missing shipping, returns or cart info: search_pages for it (e.g. "shipping", "returns", "refund"). If a matching page exists but isn't linked, that's the fix: link it from the footer. If none exists, say the crawl found no such page.
- Accessibility: page_facts on the affected page to see what is there.`,
    tools: ["search_pages", "page_facts"],
    limits: LIMITS,
    maxFindings: 2,
  },
];

export const skillByName = (name: string) => SKILLS.find((s) => s.name === name);

/** The skill that owns a finding (first match), or null. */
export function ownerOf(f: Finding): AgentSkill | null {
  return SKILLS.find((s) => s.owns(f)) ?? null;
}
