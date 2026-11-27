/**
 * Read-only tools for the agents (chat + audit investigation). None of
 * them can change a store. Network tools go through the audit's polite
 * fetcher — per-host limits, URL policy on every redirect hop, the
 * request budget — and `page_facts` only reads pages on the audited
 * store. Store text in results is clipped and, in evidence lines,
 * quoted (so a number in a page title never counts as "measured").
 */

import { z } from "zod";
import type { AgentTool, ToolOutput } from "./loop";
import { checkLinkStatus, staticFetch, type PageFacts, type PoliteFetcher } from "../crawl";
import type { Finding } from "../report";
import { clip } from "../textGuards";
import { linkTargetOf } from "./guard";

export interface PageRef {
  url: string;
  title: string | null;
}

export interface ToolContext {
  storeOrigin: string;
  fetcher: PoliteFetcher;
  /** Report cards: number → finding (+ how many pages share it). */
  cards: { n: number; finding: Finding; pages: number }[];
  /** Crawled pages with titles (search_pages; no network). */
  pageIndex: PageRef[];
  /** Facts already crawled this audit — page_facts reuses them instead of a request. */
  crawled?: Map<string, PageFacts>;
  /** Chat only: re-check a card's finding on the live store. */
  reverify?: (n: number) => Promise<{ outcome: string; note: string }>;
}

const path = (u: string) => {
  try {
    const p = new URL(u);
    return p.pathname || "/";
  } catch {
    return u;
  }
};
const q = (s: string | null | undefined, max = 80) => (s ? `"${clip(s.replace(/"/g, "'"), max)}"` : "none");
const norm = (u: string) => u.replace(/#.*$/, "").replace(/\/+$/, "");

/** Resolve a URL or path the model sent against the store; null if not on the store. */
function onStore(urlOrPath: string, origin: string): string | null {
  try {
    const u = new URL(urlOrPath, origin);
    return u.origin === origin ? u.href : null;
  } catch {
    return null;
  }
}

function summarize(f: PageFacts) {
  return {
    url: f.url,
    status: f.skipped ? `skipped (${f.skipped})` : f.unreachable ? f.fetchError : f.httpStatus ?? 200,
    title: f.title && clip(f.title, 120),
    metaDescription: f.metaDescription ? clip(f.metaDescription, 160) : null,
    h1: f.headings.filter((h) => h.level === 1).map((h) => clip(h.text, 80)).slice(0, 3),
    links: f.links.length,
    internalLinks: f.links.filter((l) => l.internal).slice(0, 25).map((l) => ({ href: path(l.href), text: clip(l.text, 40) })),
    images: f.images.length,
    imagesMissingAlt: f.images.filter((i) => i.alt === null).length,
    thirdPartyScripts: f.scripts.filter((s) => s.thirdParty && s.src).map((s) => clip(s.src!, 120)).slice(0, 10),
    inlineScriptsOnly: f.scripts.length === 0,
  };
}

function cardView(c: ToolContext["cards"][number]) {
  return {
    card: c.n,
    severity: c.finding.severity,
    check: c.finding.check,
    title: clip(c.finding.title, 160),
    detail: clip(c.finding.detail, 300),
    pages: c.pages,
    linkTarget: linkTargetOf(c.finding) ?? undefined,
    evidence: c.finding.evidence.slice(0, 3).map((e) => ({ page: e.url, selector: e.selector && clip(e.selector, 160), measured: clip(e.measured, 160) })),
  };
}

/** Keeps each tool's argument types inferred from its zod schema. */
function defineTool<S extends z.ZodTypeAny>(t: AgentTool<S>): AgentTool {
  return t as unknown as AgentTool;
}

export function makeTools(ctx: ToolContext, opts: { reverify?: boolean } = {}): AgentTool[] {
  const tools: AgentTool[] = [];

  tools.push(defineTool({
    name: "get_finding",
    description: "Get one report card by its number, with its evidence.",
    parameters: { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false },
    schema: z.object({ n: z.number().int().min(1) }),
    network: false,
    run: async ({ n }) => {
      const c = ctx.cards.find((x) => x.n === n);
      if (!c) return { result: { error: `There is no card ${n}.` }, evidence: `get_finding ${n}: no such card` };
      return { result: cardView(c), evidence: `read card ${n}`, check: c.finding.check };
    },
  }));

  tools.push(defineTool({
    name: "list_findings",
    description: "List report cards, optionally filtered by severity or check (links, images, meta, performance, mobile, …).",
    parameters: {
      type: "object",
      properties: {
        severity: { type: "string", enum: ["critical", "major", "minor"] },
        check: { type: "string" },
      },
      additionalProperties: false,
    },
    schema: z.object({ severity: z.enum(["critical", "major", "minor"]).optional(), check: z.string().max(40).optional() }),
    network: false,
    run: async ({ severity, check }) => {
      const list = ctx.cards
        .filter((c) => (!severity || c.finding.severity === severity) && (!check || c.finding.check === check))
        .slice(0, 20)
        .map((c) => ({ card: c.n, severity: c.finding.severity, check: c.finding.check, title: clip(c.finding.title, 120), pages: c.pages }));
      return { result: list, evidence: `listed ${list.length} card(s)${severity ? ` (${severity})` : ""}${check ? ` (${check})` : ""}` };
    },
  }));

  tools.push(defineTool({
    name: "search_pages",
    description:
      "Search the store's crawled pages by words in the URL or title (no request is made). Use it to find the page a broken link probably meant.",
    parameters: { type: "object", properties: { query: { type: "string", minLength: 2, maxLength: 60 } }, required: ["query"], additionalProperties: false },
    schema: z.object({ query: z.string().min(2).max(60) }),
    network: false,
    run: async ({ query }) => {
      const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
      const hits = ctx.pageIndex
        .map((p) => {
          // A word in the URL slug and in the title counts twice: the page
          // *about* scarves beats one that merely mentions merino.
          const slug = path(p.url).toLowerCase();
          const title = (p.title ?? "").toLowerCase();
          return { p, score: words.filter((w) => slug.includes(w)).length + words.filter((w) => title.includes(w)).length };
        })
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map((h) => ({ path: path(h.p.url), title: h.p.title && clip(h.p.title, 100), score: h.score }));
      // The best match is stated outright: ties are broken by rank, so the
      // model doesn't have to guess between "Merino Socks" and "Wool Scarf".
      const best = hits[0];
      return {
        result: { bestMatch: best ?? null, otherMatches: hits.slice(1) },
        evidence: best
          ? `searched crawled pages for ${q(query, 40)} → best match ${best.path} ${q(best.title, 60)}`
          : `searched crawled pages for ${q(query, 40)} → no match`,
      };
    },
  }));

  tools.push(defineTool({
    name: "page_facts",
    description:
      "Read one page of the audited store: status, title, meta description, h1, internal links, image counts, third-party scripts. Store pages only.",
    parameters: { type: "object", properties: { url: { type: "string", maxLength: 2048 } }, required: ["url"], additionalProperties: false },
    schema: z.object({ url: z.string().min(1).max(2048) }),
    network: true,
    run: async ({ url }): Promise<ToolOutput> => {
      const target = onStore(url, ctx.storeOrigin);
      if (!target) return { result: { error: "Only pages on the audited store can be read." }, evidence: `page_facts refused: not on the store` };
      const cached = ctx.crawled?.get(norm(target));
      const facts = cached ?? (await staticFetch(target, ctx.fetcher));
      const s = summarize(facts);
      return {
        result: { ...s, source: cached ? "this audit's crawl" : "fetched now" },
        evidence: `read ${path(target)} → ${typeof s.status === "number" ? `HTTP ${s.status}` : s.status}, title ${q(s.title, 50)}${s.thirdPartyScripts.length ? `, ${s.thirdPartyScripts.length} third-party script(s)` : ""}`,
        check: "structure",
      };
    },
  }));

  tools.push(defineTool({
    name: "check_link",
    description: "Check a link's HTTP status right now (HEAD, then GET if needed). Store links or public sites.",
    parameters: { type: "object", properties: { url: { type: "string", maxLength: 2048 } }, required: ["url"], additionalProperties: false },
    schema: z.object({ url: z.string().min(1).max(2048) }),
    network: true,
    run: async ({ url }) => {
      let target: string;
      try {
        target = new URL(url, ctx.storeOrigin).href;
      } catch {
        return { result: { error: "Not a URL." }, evidence: "check_link: not a URL" };
      }
      const internal = new URL(target).origin === ctx.storeOrigin;
      const r = await checkLinkStatus({ href: target, text: "", internal }, ctx.fetcher);
      const shown = internal ? path(target) : target;
      if (!r) return { result: { url: target, verdict: "unknown — refused, rate-limited or budget used up" }, evidence: `checked ${shown} → no verdict`, check: "links" };
      return {
        result: { url: target, status: r.status, ok: r.ok },
        evidence: `checked ${shown} → ${r.status === 0 ? "request failed" : `HTTP ${r.status}`}`,
        check: "links",
      };
    },
  }));

  tools.push(defineTool({
    name: "follow_redirects",
    description: "Follow a URL's redirects (every hop policy-checked) and report where it finally lands and with what status.",
    parameters: { type: "object", properties: { url: { type: "string", maxLength: 2048 } }, required: ["url"], additionalProperties: false },
    schema: z.object({ url: z.string().min(1).max(2048) }),
    network: true,
    run: async ({ url }) => {
      const target = new URL(url, ctx.storeOrigin).href;
      const { res, finalUrl } = await ctx.fetcher.fetchWithUrl(target, { method: "HEAD" });
      await res.body?.cancel().catch(() => {});
      const redirected = norm(finalUrl) !== norm(target);
      return {
        result: { from: target, finalUrl, status: res.status, redirected },
        evidence: `followed ${path(target)} → ${redirected ? `redirects to ${path(finalUrl)}, ` : "no redirect, "}HTTP ${res.status}`,
        check: "links",
      };
    },
  }));

  if (opts.reverify && ctx.reverify) {
    const reverify = ctx.reverify;
    tools.push(defineTool({
      name: "reverify",
      description: "Re-check one card's issue on the live store now (only after the owner says they fixed it). Read-only.",
      parameters: { type: "object", properties: { n: { type: "integer", minimum: 1 } }, required: ["n"], additionalProperties: false },
      schema: z.object({ n: z.number().int().min(1) }),
      network: true,
      run: async ({ n }) => {
        const c = ctx.cards.find((x) => x.n === n);
        if (!c) return { result: { error: `There is no card ${n}.` }, evidence: `reverify ${n}: no such card` };
        const r = await reverify(n);
        return { result: r, evidence: `re-checked card ${n} on the live store → ${r.outcome}`, check: c.finding.check };
      },
    }));
  }

  return tools;
}
