/**
 * Orchestrator — the audit loop (AGENT.md §7, §9).
 *
 * discover → crawl (Tier 1, polite) → render key pages (Tier 2)
 * → check (deterministic) → follow up on broken-link clusters
 * → synthesize (or raw-findings mode) → propose fixes.
 *
 * The loop always terminates: page cap, per-page timeout, max 2
 * follow-up fetches per finding cluster. The model only ever sees
 * checker output, never raw HTML dumps.
 */

import {
  checkLinkStatuses,
  resolveImageSizes,
  staticFetch,
  PoliteFetcher,
  type PageFacts,
} from "./crawl";
import { discoverPages, isAllowed, MAX_PAGES } from "./discover";
import { renderPage, type RenderFacts } from "./render";
import { runAllCheckers } from "./checkers/index";
import { rankFindings, type Finding } from "./report";
import {
  groupFindings,
  rawSynthesis,
  synthesizeFindings,
  type FindingGroup,
  type Synthesis,
} from "./synthesize";
import { generateFixes, type FixDiff } from "./fixer";
import {
  callModelWithBackoff,
  createOpenAICall,
  type ModelCall,
} from "./model";

export interface AuditReport {
  url: string;
  startedAt: string;
  /** "agent" = synthesis ran; "raw" = checkers only, labelled. */
  mode: "agent" | "raw";
  pagesCrawled: number;
  /** Every crawled URL, in crawl order (the workspace page picker). */
  pages: string[];
  pagesUnreachable: string[];
  findings: Finding[];
  groups: FindingGroup[];
  summary: string[];
  explanations: Record<string, string>;
  fixes: FixDiff[];
  renderAvailable: boolean;
  renderUnavailableReason?: string;
  warnings: string[];
  strippedSentences: string[];
}

export interface AuditDeps {
  fetchFn?: typeof fetch;
  renderPageFn?: (url: string) => Promise<RenderFacts>;
  callModel?: ModelCall | null;
  maxPages?: number;
  skipRender?: boolean;
  minIntervalMs?: number;
  onProgress?: (msg: string) => void;
}

export class AuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditError";
  }
}

function makeModelCall(): ModelCall | null {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";
  const raw = createOpenAICall(key, model);
  return (opts) => callModelWithBackoff(raw, opts);
}

/** Key pages for Tier 2: homepage + up to 5 products + 2 collections + cart. */
export function pickKeyPages(pages: PageFacts[]): PageFacts[] {
  const home = pages.find((p) => p.pageType === "home");
  const products = pages.filter((p) => p.pageType === "product").slice(0, 5);
  const collections = pages.filter((p) => p.pageType === "collection").slice(0, 2);
  const cart = pages.find((p) => p.pageType === "cart");
  const picked: PageFacts[] = [];
  for (const p of [home, ...products, ...collections, cart]) {
    if (p && !picked.includes(p)) picked.push(p);
  }
  return picked;
}

export async function runAudit(
  storeUrl: string,
  deps: AuditDeps = {},
): Promise<AuditReport> {
  let base: URL;
  try {
    base = new URL(storeUrl);
  } catch {
    throw new AuditError(`Not a valid URL: ${storeUrl}`);
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new AuditError("Only http(s) store URLs can be audited.");
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const renderPageFn = deps.renderPageFn ?? renderPage;
  const callModel = deps.callModel ?? makeModelCall();
  const maxPages = deps.maxPages ?? MAX_PAGES;
  const progress = deps.onProgress ?? (() => {});
  const warnings: string[] = [];
  const startedAt = new Date().toISOString();

  // The polite fetcher is created first so discovery is rate-limited
  // like the rest of the crawl.
  const fetcher = new PoliteFetcher(fetchFn, deps.minIntervalMs ?? 1000);

  // 1. Discover pages (sitemap first, homepage links as fallback).
  progress("Discovering pages…");
  const discovery = await discoverPages(storeUrl, fetcher);
  warnings.push(...discovery.warnings);
  if (discovery.skippedByRobots.length > 0) {
    warnings.push(
      `Skipped ${discovery.skippedByRobots.length} page(s) disallowed by robots.txt.`,
    );
  }
  const disallowed = new Set(discovery.skippedByRobots);
  const pageUrls = discovery.pages.slice(0, maxPages);
  progress(`Discovered ${pageUrls.length} pages.`);

  // 2. Crawl Tier 1, politely.
  const pages: PageFacts[] = [];
  const homepageLinks = new Set<string>();
  const imageSizeCache = new Map<string, number | null>();
  for (let i = 0; i < pageUrls.length; i++) {
    const url = pageUrls[i];
    progress(`Crawling ${i + 1}/${pageUrls.length}: ${url}`);
    let facts = await staticFetch(url, fetcher);
    if (!facts.unreachable) {
      facts = await resolveImageSizes(facts, fetcher, imageSizeCache);
    }
    pages.push(facts);
    if (facts.pageType === "home") {
      for (const l of facts.links) if (l.internal) homepageLinks.add(l.href);
    }
  }
  for (const p of pages) {
    p.linkedFromHomepage = homepageLinks.has(p.url);
  }
  const pagesUnreachable = pages.filter((p) => p.unreachable).map((p) => p.url);

  // 3. Check link statuses once per unique href, attach to pages.
  // Robots-disallowed URLs are never requested, even for a HEAD —
  // whether they came from the sitemap or were only linked.
  const uniqueLinks = new Map<string, { status: number; ok: boolean }>();
  const allLinks = pages.flatMap((p) => p.links);
  // Dedupe while filtering: nav and footer links repeat on every page,
  // and each repeat would cost a second at the polite rate.
  const queued = new Set<string>();
  const toCheck = allLinks.filter((l) => {
    if (queued.has(l.href) || disallowed.has(l.href.replace(/\/+$/, ""))) return false;
    if (l.internal && !isAllowed(l.href, discovery.rules)) return false;
    queued.add(l.href);
    return true;
  });
  progress(`Checking ${toCheck.length} links…`);
  const checked = await checkLinkStatuses(toCheck, fetcher);
  for (const c of checked) uniqueLinks.set(c.href, { status: c.status ?? 0, ok: c.ok ?? false });
  for (const page of pages) {
    for (const link of page.links) {
      const s = uniqueLinks.get(link.href);
      if (s) {
        link.status = s.status;
        link.ok = s.ok;
      }
    }
  }

  // 4. Render key pages (Tier 2). A failed render is skipped, never fatal.
  const renders = new Map<string, RenderFacts>();
  let renderAvailable = false;
  let renderUnavailableReason: string | undefined;
  if (!deps.skipRender) {
    const keyPages = pickKeyPages(pages.filter((p) => !p.unreachable));
    for (const page of keyPages) {
      progress(`Rendering ${page.url}…`);
      const render = await renderPageFn(page.url);
      renders.set(page.url, render);
      if (render.available) renderAvailable = true;
      else renderUnavailableReason = render.unavailableReason;
    }
    if (!renderAvailable) {
      // The raw Playwright error carries server paths and an ASCII box;
      // the report (and the UI) get a short, plain reason instead.
      renderUnavailableReason = /Executable doesn't exist|install/i.test(renderUnavailableReason ?? "")
        ? "Chromium isn't installed on this server"
        : "the headless browser failed to start";
      warnings.push(`Tier 2 render unavailable (${renderUnavailableReason}) — report uses Tier 1 facts only.`);
    }
  } else {
    warnings.push("Tier 2 render skipped — report uses Tier 1 facts only.");
  }

  // 5. Run the deterministic checkers.
  let findings = rankFindings(runAllCheckers(pages, renders));

  // 6. Follow up: a broken-link cluster (3+ on one page) gets up to
  // 2 redirect follows to find where the links actually land.
  const brokenByPage = new Map<string, string[]>();
  for (const page of pages) {
    const broken = page.links.filter((l) => l.internal && l.ok === false).map((l) => l.href);
    if (broken.length >= 3) brokenByPage.set(page.url, broken.slice(0, 2));
  }
  for (const [pageUrl, links] of brokenByPage) {
    for (const href of links) {
      try {
        const res = await fetcher.fetch(href, { redirect: "follow" });
        if (res.url !== href) {
          warnings.push(`Broken link on ${pageUrl} redirects to ${res.url} (HTTP ${res.status}).`);
        }
      } catch {
        // Still broken — the finding already says so.
      }
    }
  }

  // 7. Synthesize (or raw-findings mode when the model is down).
  let synthesis: Synthesis;
  if (callModel) {
    try {
      synthesis = await synthesizeFindings(findings, callModel);
    } catch {
      warnings.push("AI synthesis failed — showing raw findings.");
      synthesis = rawSynthesis(findings);
    }
  } else {
    synthesis = rawSynthesis(findings);
  }

  // 8. Propose fixes for the top fixable findings.
  const fixes = await generateFixes(findings, pages, callModel);

  return {
    url: storeUrl,
    startedAt,
    mode: synthesis.mode,
    pagesCrawled: pages.length,
    pages: pages.map((p) => p.url),
    pagesUnreachable,
    findings,
    groups: groupFindings(findings),
    summary: synthesis.summary,
    explanations: synthesis.explanations,
    fixes,
    renderAvailable,
    renderUnavailableReason,
    warnings,
    strippedSentences: synthesis.strippedSentences,
  };
}
