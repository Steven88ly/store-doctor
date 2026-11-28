/**
 * Orchestrator — the audit loop (AGENT.md §7, §9).
 *
 * discover → crawl (Tier 1, parallel + polite) → link checks ∥ render
 * key pages (Tier 2) → check (deterministic) → synthesize ∥ fix drafts.
 *
 * The agent swarm (lib/agent/swarm.ts) runs alongside: wave 1 starts on
 * the Tier 1 findings as soon as links are checked, while the browser is
 * still rendering; wave 2 takes findings only the render produced, in
 * parallel with the summary and fix drafts. Without a model, the old
 * deterministic redirect follow-up runs instead.
 *
 * The loop always terminates: page cap, per-page timeout, max 2
 * follow-up fetches per finding cluster. The model only ever sees
 * checker output, never raw HTML dumps.
 */

import {
  CancelledError,
  checkLinkStatus,
  EXTERNAL_HOSTS_IN_PARALLEL,
  RateLimitedError,
  resolveImageSizes,
  staticFetch,
  PoliteFetcher,
  STORE_CONCURRENCY,
  type LinkFact,
  type PageFacts,
  type SkipReason,
} from "./crawl";
import { discoverPages, isAllowed, MAX_PAGES } from "./discover";
import { crawlPolicy } from "./urlGuard";
import { openRenderer, type RenderFacts } from "./render";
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
import type { Investigation } from "./agent/investigate";
import { findingKey, mergeWaves, runSwarm } from "./agent/swarm";
import {
  buildPreview,
  LIVE_MAX_FINDINGS,
  LIVE_PREVIEW_INTERVAL_MS,
  singlePageFindings,
  toLive,
  type LiveEvent,
} from "./live";
import type { PageRef } from "./agent/tools";
import {
  makeModelCall,
  makeToolModelCall,
  withTokenBudget,
  type ModelCall,
  type ToolModelCall,
  type ModelUsage,
} from "./model";

/** What the UI needs from a Tier 2 render — no raw DOM text. */
export interface RenderSummary {
  url: string;
  available: boolean;
  lcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  pageWeightBytes: number | null;
  mobileOverflow: boolean;
  mobileScreenshot?: string;
}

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
  /** Tier 2 measurements per rendered page (numbers + mobile screenshot). */
  renders: RenderSummary[];
  warnings: string[];
  strippedSentences: string[];
  /** Wall-clock per phase; links and render overlap, so they don't sum to the total. */
  timings: PhaseTiming[];
  /** The investigation agent's notes and tool steps (null when it didn't run). */
  investigation: Investigation | null;
  /** Crawled pages with titles — the chat agent's search_pages index. */
  pageIndex: PageRef[];
  /** Every model call this audit made (telemetry: latency, tokens, cost estimate). */
  aiUsage: ModelUsage[];
}

export interface PhaseTiming {
  phase: "discover" | "crawl" | "links" | "render" | "investigate" | "synthesize" | "fixes" | "total";
  ms: number;
}

/** What the merchant is told when the store keeps the crawler out entirely. */
export const SKIP_ERRORS: Record<Exclude<SkipReason, "budget">, string> = {
  password:
    "This store is password-protected, so its storefront isn't public yet — Store Doctor only audits public pages.",
  "bot-wall":
    "This store's bot protection blocked the crawler, so there's nothing honest to report. Store Doctor never tries to get past bot protection.",
  "rate-limited": "The store is rate-limiting automated requests right now — try again in a few minutes.",
};

/** Per-audit cap on model tokens (synthesis, fix drafts, the agent swarm). */
export const AUDIT_TOKEN_BUDGET = 80_000;

/** Same page for link reuse: no fragment, no trailing slash. */
function normalizeHref(u: string): string {
  return u.replace(/#.*$/, "").replace(/\/+$/, "");
}

/**
 * Internal links first (a broken one is critical), then external links
 * round-robin by host — so parallel workers spread across hosts instead
 * of queueing behind one host's one-at-a-time lane.
 */
export function internalFirstHostsInterleaved(links: LinkFact[]): LinkFact[] {
  const internal = links.filter((l) => l.internal);
  const byHost = new Map<string, LinkFact[]>();
  for (const l of links) {
    if (l.internal) continue;
    let host = "";
    try {
      host = new URL(l.href).host;
    } catch {
      // keep ""
    }
    const list = byHost.get(host) ?? [];
    list.push(l);
    byHost.set(host, list);
  }
  const external: LinkFact[] = [];
  const queues = [...byHost.values()];
  while (queues.some((q) => q.length > 0)) {
    for (const q of queues) {
      const next = q.shift();
      if (next) external.push(next);
    }
  }
  return [...internal, ...external];
}

/** One progress event: which phase, a message for people, optional counts. */
export interface AuditProgress {
  phase: "discover" | "crawl" | "links" | "render" | "investigate" | "analyse";
  message: string;
  done?: number;
  total?: number;
  /** The page being worked on, when there is one. */
  url?: string;
}

export interface AuditDeps {
  fetchFn?: typeof fetch;
  renderPageFn?: (url: string) => Promise<RenderFacts>;
  /** Tool-calling model for the investigation agent (default: from env when callModel is too). */
  callToolModel?: ToolModelCall | null;
  callModel?: ModelCall | null;
  maxPages?: number;
  skipRender?: boolean;
  minIntervalMs?: number;
  /** Live progress for the UI (streamed by /api/audit). */
  onProgress?: (p: AuditProgress) => void;
  /** Live view for the UI: page previews, issues so far, screenshots, agent steps. */
  onLive?: (e: LiveEvent) => void;
  /** Minimum gap between live page previews (default LIVE_PREVIEW_INTERVAL_MS; tests use 0). */
  livePreviewIntervalMs?: number;
  /** Hard cap on requests to the store and its links (default MAX_REQUESTS). */
  maxRequests?: number;
  /** Stop crawling/checking after this long (default AUDIT_DEADLINE_MS). */
  deadlineMs?: number;
  /** The client went away: stop sending requests. */
  signal?: AbortSignal;
}

/**
 * Per-audit request budget. The demo store needs ~120; at 1 req/s this
 * cap keeps the worst case inside the 300 s function limit with room
 * for synthesis, however many links a store has.
 */
export const MAX_REQUESTS = 240;
/** Crawling + link checks stop here, leaving time for synthesis/render. */
export const AUDIT_DEADLINE_MS = 250_000;
/** Tier 2 render gets at most this long, and must end this long after the audit started. */
export const RENDER_BUDGET_MS = 75_000;
const RENDER_HARD_END_MS = 255_000;
/** Share of the budget held back for link checks (broken links are critical). */
const LINK_CHECK_RESERVE = 0.3;

export class AuditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuditError";
  }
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

/**
 * Run a full audit. A cancelled audit (client disconnected) always
 * surfaces as an AuditError, wherever in the pipeline it stopped.
 */
export async function runAudit(storeUrl: string, deps: AuditDeps = {}): Promise<AuditReport> {
  try {
    return await runAuditSteps(storeUrl, deps);
  } catch (err) {
    if (err instanceof CancelledError) throw new AuditError("Audit cancelled.");
    throw err;
  }
}

async function runAuditSteps(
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
  const aiUsage: ModelUsage[] = [];
  const timings: PhaseTiming[] = [];
  const baseModel = deps.callModel === undefined ? makeModelCall(aiUsage) : deps.callModel;
  const callModel = baseModel ? withTokenBudget(baseModel, aiUsage, AUDIT_TOKEN_BUDGET) : null;
  const baseToolModel =
    deps.callToolModel !== undefined ? deps.callToolModel : deps.callModel === undefined ? makeToolModelCall(aiUsage) : null;
  const callToolModel = baseToolModel ? withTokenBudget(baseToolModel, aiUsage, AUDIT_TOKEN_BUDGET) : null;
  const maxPages = deps.maxPages ?? MAX_PAGES;
  const progress = deps.onProgress ?? (() => {});
  const live = deps.onLive;
  // Raw HTML of crawled pages, kept only for live previews (capped).
  const liveHtml = new Map<string, { html: string; finalUrl: string }>();
  let liveFound = 0;
  let lastPreviewAt = 0;
  const warnings: string[] = [];
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();

  // The polite fetcher is created first so discovery is rate-limited
  // like the rest of the crawl.
  const fetcher = new PoliteFetcher(
    fetchFn,
    deps.minIntervalMs ?? 1000,
    undefined,
    // Every request (and redirect hop): the audited store or public URLs.
    crawlPolicy(base.origin),
    deps.signal,
  );
  const budget = deps.maxRequests ?? MAX_REQUESTS;
  fetcher.budget = budget;
  const deadline = Date.now() + (deps.deadlineMs ?? AUDIT_DEADLINE_MS);
  const outOfTime = () => Date.now() >= deadline;
  const checkCancelled = () => {
    if (deps.signal?.aborted) throw new AuditError("Audit cancelled.");
  };

  // 1. Discover pages (sitemap first, homepage links as fallback).
  progress({ phase: "discover", message: "Reading the sitemap and robots.txt…" });
  let phaseStart = Date.now();
  let discovery: Awaited<ReturnType<typeof discoverPages>>;
  try {
    discovery = await discoverPages(storeUrl, fetcher);
  } catch (err) {
    if (err instanceof RateLimitedError) throw new AuditError(SKIP_ERRORS["rate-limited"]);
    throw err;
  }
  if (discovery.blockedByRobots) {
    throw new AuditError(
      "This store's robots.txt asks crawlers not to visit it (or couldn't be read), so Store Doctor won't audit it.",
    );
  }
  warnings.push(...discovery.warnings);
  if (discovery.skippedByRobots.length > 0) {
    warnings.push(
      `Skipped ${discovery.skippedByRobots.length} page(s) disallowed by robots.txt.`,
    );
  }
  if (discovery.rules.crawlDelayMs) {
    fetcher.setCrawlDelay(discovery.rules.crawlDelayMs);
    warnings.push(
      `robots.txt asks for ${discovery.rules.crawlDelayMs / 1000}s between requests — honoured, one request at a time.`,
    );
  }
  const disallowed = new Set(discovery.skippedByRobots);
  const pageUrls = discovery.pages.slice(0, maxPages);
  progress({ phase: "discover", message: `Found ${pageUrls.length} pages to check.` });
  timings.push({ phase: "discover", ms: Date.now() - phaseStart });

  // 2. Crawl Tier 1 with parallel workers — the fetcher keeps each host
  // polite — within the request budget and deadline. Hitting a limit
  // skips work; it never turns into a finding.
  phaseStart = Date.now();
  const imageSizeCache = new Map<string, number | null>();
  const linkReserve = Math.floor(budget * LINK_CHECK_RESERVE);
  const crawlRoom = () => budget - fetcher.requestCount - linkReserve;
  let crawlStop: string | null = null;
  const results: (PageFacts | undefined)[] = new Array(pageUrls.length);
  let nextPage = 0;
  let pagesDone = 0;
  const crawlWorker = async () => {
    for (;;) {
      checkCancelled();
      if (crawlStop || fetcher.rateLimited) return;
      if (nextPage >= pageUrls.length) return;
      if (outOfTime()) {
        crawlStop = "time limit";
        return;
      }
      if (crawlRoom() < 1) {
        crawlStop = "request budget";
        return;
      }
      const i = nextPage++;
      const url = pageUrls[i];
      let captured: { html: string; finalUrl: string } | null = null;
      let facts = await staticFetch(url, fetcher, live ? (html, finalUrl) => (captured = { html, finalUrl }) : undefined);
      checkCancelled(); // a cancelled fetch looks "unreachable" — don't record it
      if (!facts.unreachable && !facts.skipped && crawlRoom() > 0) {
        facts = await resolveImageSizes(facts, fetcher, imageSizeCache, crawlRoom());
      }
      results[i] = facts;
      if (live && captured && !facts.unreachable && !facts.skipped) emitPageLive(facts, captured);
      pagesDone++;
      progress({ phase: "crawl", message: `Reading pages: ${pagesDone} of ${pageUrls.length}`, done: pagesDone, total: pageUrls.length, url });
    }
  };
  // Live view: the page just read, with the issues it shows on its own.
  function emitPageLive(facts: PageFacts, page: { html: string; finalUrl: string }) {
    if (!live) return;
    if (liveHtml.size < 50 && page.html.length <= 1_000_000) liveHtml.set(facts.url, page);
    const found = singlePageFindings(facts);
    const fresh = found.slice(0, Math.max(0, LIVE_MAX_FINDINGS - liveFound));
    liveFound += fresh.length;
    if (fresh.length > 0) live({ type: "findings", mode: "add", stage: "crawl", findings: fresh.map(toLive) });
    const now = Date.now();
    if (now - lastPreviewAt < (deps.livePreviewIntervalMs ?? LIVE_PREVIEW_INTERVAL_MS) && !fresh.some((f) => f.severity === "critical")) return;
    const preview = buildPreview(page.html, page.finalUrl, facts.url, found, "reading");
    if (preview) {
      lastPreviewAt = now;
      live(preview);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, fetcher.storeInFlightCap) }, crawlWorker));
  checkCancelled();
  const fetched = results.filter((p): p is PageFacts => p !== undefined);
  if (fetched.some((p) => p.skipped === "budget")) crawlStop ??= "request budget";
  // Pages the store kept us out of are not audited — and not findings.
  const skippedPages = fetched.filter((p) => p.skipped && p.skipped !== "budget");
  const pages = fetched.filter((p) => !p.skipped);
  if (pages.length === 0 && skippedPages.length > 0) {
    const reasons = skippedPages.map((p) => p.skipped!);
    const reason = reasons.includes("password") ? "password" : reasons.includes("bot-wall") ? "bot-wall" : "rate-limited";
    throw new AuditError(SKIP_ERRORS[reason]);
  }
  const countOf = (r: SkipReason) => skippedPages.filter((p) => p.skipped === r).length;
  if (countOf("bot-wall") > 0) {
    warnings.push(`${countOf("bot-wall")} page(s) were blocked by the store's bot protection and weren't audited (Store Doctor never tries to get past it).`);
  }
  if (countOf("password") > 0) warnings.push(`${countOf("password")} page(s) are behind the store password and weren't audited.`);
  if (fetcher.rateLimited) {
    warnings.push(
      `The store started rate-limiting us (HTTP 429), so Store Doctor backed off and stopped early — ${pageUrls.length - pages.length} page(s) weren't audited.`,
    );
  }
  const homepageLinks = new Set<string>();
  for (const p of pages) {
    if (p.pageType === "home") for (const l of p.links) if (l.internal) homepageLinks.add(l.href);
  }
  for (const p of pages) {
    p.linkedFromHomepage = homepageLinks.has(p.url);
  }
  const pagesUnreachable = pages.filter((p) => p.unreachable).map((p) => p.url);
  if (crawlStop) {
    warnings.push(
      `Stopped after crawling ${pages.length} of ${pageUrls.length} pages — ${crawlStop} reached. Uncrawled pages aren't reported.`,
    );
  }
  timings.push({ phase: "crawl", ms: Date.now() - phaseStart });

  const pageIndex: PageRef[] = pages
    .filter((p) => !p.unreachable)
    .slice(0, 60)
    .map((p) => ({ url: p.url, title: p.title ? p.title.slice(0, 200) : null }));
  const toolCtx = {
    storeOrigin: base.origin,
    fetcher,
    pageIndex,
    crawled: new Map(pages.map((p) => [normalizeHref(p.url), p])),
  };

  // The agent swarm, wave 1: starts on the Tier 1 findings the moment
  // links are checked, while the browser is still rendering.
  const swarm = { running: 0, startedAt: 0 };
  let wave1: Promise<{ inv: Investigation | null; findings: Finding[] }> | null = null;
  let tier1Keys = new Set<string>();
  const startSwarmWave = (wave: 1 | 2, all: Finding[], include?: (f: Finding) => boolean) => {
    if (!swarm.startedAt) swarm.startedAt = Date.now();
    swarm.running++;
    const wave_ = runSwarm(all, toolCtx, callToolModel!, {
      wave,
      include,
      signal: deps.signal,
      onPlan: live && ((p) => live({ type: "plan", ...p })),
      onStep: live && ((a, step) => live({ type: "agent", ...a, tool: step.tool, ok: step.ok, evidence: step.evidence })),
    })
      .catch((err) => {
        if (err instanceof CancelledError) throw err;
        warnings.push(`The investigation agents failed (wave ${wave}) — findings are unaffected.`);
        return null;
      })
      .then((inv) => {
        swarm.running--;
        return { inv, findings: all };
      });
    // Awaited later; if the audit fails first, don't leave it unhandled.
    wave_.catch(() => {});
    return wave_;
  };
  const startWave1 = () => {
    if (!callToolModel && !live) return;
    const tier1 = rankFindings(runAllCheckers(pages, new Map()));
    if (live) {
      // Every Tier 1 issue now (links included), and the page with the worst one.
      live({ type: "findings", mode: "replace", stage: "tier1", findings: tier1.slice(0, LIVE_MAX_FINDINGS).map(toLive) });
      const worst = tier1[0];
      const where = worst && (worst.evidence[0]?.url || worst.affectedUrls[0]);
      const page = where ? liveHtml.get(where) : undefined;
      const preview = page && buildPreview(page.html, page.finalUrl, where!, tier1, "found");
      if (preview) live(preview);
    }
    if (!callToolModel || outOfTime()) return;
    tier1Keys = new Set(tier1.map(findingKey));
    if (tier1.some((f) => f.severity !== "minor")) wave1 = startSwarmWave(1, tier1);
  };

  // 3 + 4 run at the same time: link checks (mostly other hosts) and the
  // Tier 2 render (one real browser, like one shopper) don't wait for
  // each other.
  const linkState = { done: 0, total: 0, finished: false };
  const renderState = { done: 0, total: 0, running: false };
  const reportLinksAndRender = (url?: string) => {
    if (!linkState.finished) {
      const browser = renderState.running && renderState.total > 0 ? ` · real browser: page ${renderState.done} of ${renderState.total}` : "";
      progress({ phase: "links", message: `Checking links: ${linkState.done} of ${linkState.total}${browser}`, done: linkState.done, total: linkState.total, url });
    } else if (renderState.running) {
      const agents = swarm.running > 0 ? " · agents investigating" : "";
      progress({ phase: "render", message: `Loading page ${renderState.done} of ${renderState.total} in a real browser${agents}`, done: renderState.done, total: renderState.total, url });
    }
  };

  // 3. Check link statuses once per unique href, attach to pages.
  const checkLinks = async () => {
    const start = Date.now();
    const uniqueLinks = new Map<string, { status: number; ok: boolean }>();
    // A link to a page we already crawled takes that page's status —
    // no second request for the same page.
    const crawledStatus = new Map<string, number>();
    for (const p of pages) if (p.httpStatus !== undefined) crawledStatus.set(normalizeHref(p.url), p.httpStatus);
    // Robots-disallowed URLs are never requested, even for a HEAD —
    // whether they came from the sitemap or were only linked. Nav and
    // footer links repeat on every page: one check each.
    const queued = new Set<string>();
    const toCheck: LinkFact[] = [];
    for (const l of pages.flatMap((p) => p.links)) {
      if (queued.has(l.href) || disallowed.has(l.href.replace(/\/+$/, ""))) continue;
      if (l.internal && !isAllowed(l.href, discovery.rules)) continue;
      queued.add(l.href);
      const known = l.internal ? crawledStatus.get(normalizeHref(l.href)) : undefined;
      if (known !== undefined) {
        uniqueLinks.set(l.href, { status: known, ok: known >= 200 && known < 400 });
        continue;
      }
      toCheck.push(l);
    }
    const ordered = internalFirstHostsInterleaved(toCheck);
    linkState.total = ordered.length;
    reportLinksAndRender();
    let linkStop: string | null = null;
    let nextLink = 0;
    const linkWorker = async () => {
      for (;;) {
        checkCancelled();
        if (linkStop || nextLink >= ordered.length) return;
        if (outOfTime()) {
          linkStop = "time limit";
          return;
        }
        if (fetcher.requestCount >= budget) {
          linkStop = "request budget";
          return;
        }
        const link = ordered[nextLink++];
        const r = await checkLinkStatus(link, fetcher);
        if (r) uniqueLinks.set(r.href, { status: r.status ?? 0, ok: r.ok ?? false });
        linkState.done++;
        reportLinksAndRender(link.href);
      }
    };
    await Promise.all(Array.from({ length: STORE_CONCURRENCY + EXTERNAL_HOSTS_IN_PARALLEL }, linkWorker));
    linkState.finished = true;
    const unchecked = ordered.length - ordered.filter((l) => uniqueLinks.has(l.href)).length;
    if (linkStop || unchecked > 0) {
      warnings.push(
        `Checked ${ordered.length - unchecked} of ${ordered.length} links${linkStop ? ` — ${linkStop} reached` : " — the rest refused or rate-limited our checks"}. Unchecked links aren't reported as broken.`,
      );
    }
    for (const page of pages) {
      for (const link of page.links) {
        const s = uniqueLinks.get(link.href);
        if (s) {
          link.status = s.status;
          link.ok = s.ok;
        }
      }
    }
    timings.push({ phase: "links", ms: Date.now() - start });
  };

  // 4. Render key pages (Tier 2). A failed render is skipped, never fatal.
  const renders = new Map<string, RenderFacts>();
  let renderAvailable = false;
  let renderUnavailableReason: string | undefined;
  const renderKeyPages = async () => {
    const start = Date.now();
    if (outOfTime()) {
      warnings.push("Tier 2 render skipped — time limit reached; report uses Tier 1 facts only.");
      return;
    }
    // One browser for the whole audit (launching is the slow part),
    // unless a test injected its own render function.
    const renderer = deps.renderPageFn
      ? { render: deps.renderPageFn, close: async () => {} }
      : await openRenderer(storeUrl);
    const renderEnd = Math.min(Date.now() + RENDER_BUDGET_MS, startedMs + RENDER_HARD_END_MS);
    const keyPages = pickKeyPages(pages.filter((p) => !p.unreachable));
    renderState.total = keyPages.length;
    renderState.running = true;
    let rendered = 0;
    try {
      for (const page of keyPages) {
        checkCancelled();
        if (Date.now() >= renderEnd) break;
        renderState.done = rendered + 1;
        reportLinksAndRender(page.url);
        const render = await renderer.render(page.url);
        rendered++;
        renders.set(page.url, render);
        if (live && render.available && render.mobileScreenshot) live({ type: "shot", url: page.url, image: render.mobileScreenshot });
        if (render.available) renderAvailable = true;
        else renderUnavailableReason = render.unavailableReason;
        // Chromium can't launch at all: no point trying every page.
        if (!render.available && /install|start|isn't set/i.test(render.unavailableReason ?? "")) break;
      }
    } finally {
      renderState.running = false;
      await renderer.close();
    }
    if (renderAvailable && rendered < keyPages.length) {
      warnings.push(`Rendered ${rendered} of ${keyPages.length} key pages in a real browser — render time limit reached.`);
    }
    if (!renderAvailable) {
      // Reasons from lib/render.ts are short and plain; anything else
      // (a raw error with paths or a stack) is replaced, never shown.
      const r = renderUnavailableReason ?? "";
      renderUnavailableReason = /Executable doesn't exist|install/i.test(r)
        ? "Chromium isn't installed on this server"
        : /^[\w\s=',.()-]{1,80}$/.test(r) && !/[\\/]/.test(r)
          ? r
          : "the headless browser failed to start";
      warnings.push(`Tier 2 render unavailable (${renderUnavailableReason}) — report uses Tier 1 facts only.`);
    }
    timings.push({ phase: "render", ms: Date.now() - start });
  };

  checkCancelled();
  if (deps.skipRender) {
    warnings.push("Tier 2 render skipped — report uses Tier 1 facts only.");
    await checkLinks();
    startWave1();
  } else {
    await Promise.all([checkLinks().then(startWave1), renderKeyPages()]);
  }
  checkCancelled();

  // 5. Run the deterministic checkers (now with the render's facts).
  progress({ phase: "analyse", message: "Running 10 checkers and ranking findings…" });
  const findings = rankFindings(runAllCheckers(pages, renders));

  // 6. Swarm wave 2: findings only the render produced (JS errors, speed,
  // mobile) — in parallel with the summary and the fix drafts.
  let wave2: Promise<{ inv: Investigation | null; findings: Finding[] }> | null = null;
  if (callToolModel && !outOfTime()) {
    const renderOnly = (f: Finding) => !tier1Keys.has(findingKey(f));
    if (findings.some((f) => f.severity !== "minor" && renderOnly(f))) wave2 = startSwarmWave(2, findings, renderOnly);
  }
  if (!callToolModel) await followUpBrokenClusters();
  if (wave1 || wave2) progress({ phase: "investigate", message: "Specialist agents finishing their investigation · writing the summary…" });

  async function followUpBrokenClusters() {
    // A broken-link cluster (3+ on one page) gets up to 2 redirect
    // follows to find where the links actually land.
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
  }

  // 7 + 8. Synthesize (or raw-findings mode) and draft fixes, at the same time.
  const synthesize = async (): Promise<Synthesis> => {
    const start = Date.now();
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
    timings.push({ phase: "synthesize", ms: Date.now() - start });
    return synthesis;
  };
  const draftFixes = async () => {
    const start = Date.now();
    const out = await generateFixes(findings, pages, callModel);
    timings.push({ phase: "fixes", ms: Date.now() - start });
    return out;
  };
  const awaitSwarm = async () => {
    const waves = await Promise.all([wave1, wave2].filter((w): w is NonNullable<typeof w> => !!w));
    if (waves.length > 0) timings.push({ phase: "investigate", ms: Date.now() - swarm.startedAt });
    return mergeWaves(waves, findings);
  };
  if (!wave1 && !wave2) progress({ phase: "analyse", message: callModel ? "Writing the summary and drafting fixes…" : "Preparing the report…" });
  const [synthesis, fixes, investigation] = await Promise.all([synthesize(), draftFixes(), awaitSwarm()]);
  checkCancelled();
  timings.push({ phase: "total", ms: Date.now() - startedMs });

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
    renders: [...renders.values()].map((r) => ({
      url: r.url,
      available: r.available,
      lcpMs: r.lcpMs,
      cls: r.cls,
      tbtMs: r.tbtMs,
      pageWeightBytes: r.pageWeightBytes,
      mobileOverflow: r.mobileOverflow,
      mobileScreenshot: r.mobileScreenshot,
    })),
    warnings,
    strippedSentences: synthesis.strippedSentences,
    timings,
    aiUsage,
    investigation,
    pageIndex,
  };
}
