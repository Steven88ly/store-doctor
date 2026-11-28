/**
 * The agent swarm: skills route findings, the lead agent's plan is
 * validated, specialists run in parallel with only their own tools, and
 * the orchestrator overlaps wave 1 with the render. The model is
 * scripted and the store is a fake fetch function — never a real store.
 */

import { describe, it, expect } from "vitest";
import { makeFinding, type Finding } from "../lib/report";
import { ownerOf, SKILLS } from "../lib/agent/skills";
import { findingKey, MAX_SWARM_FINDINGS, mergeWaves, routeByCode, runSwarm, validatePlan } from "../lib/agent/swarm";
import { PoliteFetcher } from "../lib/crawl";
import type { ToolModelCall, ToolModelOptions } from "../lib/model";
import { runAudit } from "../lib/orchestrator";
import type { RenderFacts } from "../lib/render";

const O = "https://shop.example";

const F = (check: Finding["check"], title: string, page = "/products/a", severity: Finding["severity"] = "major", selector?: string) =>
  makeFinding({
    check,
    severity,
    title,
    detail: "d",
    evidence: [{ url: `${O}${page}`, selector, measured: "m", tier: 1 }],
    affectedUrls: [`${O}${page}`],
    pageType: "product",
    linkedFromHomepage: false,
  });

const answer = (c: unknown) => ({ content: JSON.stringify(c), toolCalls: [] });
const tool = (name: string, args: unknown) => ({ content: null, toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const userOf = (o: ToolModelOptions) => JSON.parse(o.messages[1].content as string);
const page = (title: string, body = "") =>
  new Response(`<html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`, { headers: { "content-type": "text/html" } });

function ctx(fetchFn: typeof fetch = async () => page("Page")) {
  return {
    storeOrigin: O,
    fetcher: new PoliteFetcher(fetchFn, 0, 1000, () => true),
    pageIndex: [{ url: `${O}/products/wool-scarf`, title: "Herringbone Wool Scarf" }],
  };
}

describe("skills", () => {
  it("every finding type has exactly one owner, in priority order", () => {
    expect(ownerOf(F("links", "Broken link: HTTP 404"))!.name).toBe("broken-links");
    expect(ownerOf(F("links", "Page failed to load"))!.name).toBe("page-health");
    expect(ownerOf(F("performance", "JavaScript error on the page"))!.name).toBe("page-health");
    expect(ownerOf(F("performance", "Slow page: LCP 4.1s"))!.name).toBe("speed-mobile");
    expect(ownerOf(F("meta", "Missing meta description"))!.name).toBe("seo-content");
    expect(ownerOf(F("commerce", "No shipping info reachable from the storefront"))!.name).toBe("trust-access");
  });

  it("skills only list read-only tools that exist", () => {
    const known = new Set(["page_facts", "check_link", "follow_redirects", "search_pages"]);
    for (const s of SKILLS) for (const t of s.tools) expect(known.has(t)).toBe(true);
  });
});

describe("lead agent plan", () => {
  const link = F("links", "Broken link: HTTP 404");
  const meta = F("meta", "Missing meta description");
  const js = F("performance", "JavaScript error on the page");

  it("drops unknown skills and findings, and hands a misassigned finding to its owner", () => {
    const { plan } = validatePlan(
      { assignments: [{ skill: "hacker", findingIds: [link.id] }, { skill: "seo-content", findingIds: [js.id, "f-made-up"] }] },
      [link, meta, js],
    );
    const named = new Map([...plan].map(([s, l]) => [s.name, l.map((f) => f.id)]));
    expect(named.get("broken-links")).toEqual([link.id]);
    expect(named.get("page-health")).toEqual([js.id]);
    expect(named.has("seo-content")).toBe(false);
  });

  it("caps hold whatever the model asks for", () => {
    const many = Array.from({ length: 12 }, (_, i) => F("meta", `Meta issue ${i}`, `/p${i}`));
    const { plan } = validatePlan({ assignments: [{ skill: "seo-content", findingIds: many.map((f) => f.id) }] }, many);
    expect([...plan.values()].flat().length).toBeLessThanOrEqual(2);
    const mixed = SKILLS.flatMap((s, i) => [0, 1, 2].map((j) => F(["performance", "links", "meta", "mobile", "commerce"][i] as Finding["check"], `${s.name} ${j}`, `/x${i}${j}`)));
    expect([...routeByCode(mixed).values()].flat().length).toBeLessThanOrEqual(MAX_SWARM_FINDINGS);
  });

  it("falls back to code routing when the lead agent fails", async () => {
    const call: ToolModelCall = async (o) => {
      if (o.task === "plan") throw new Error("down");
      return answer({ notes: [] });
    };
    const inv = await runSwarm([link], ctx(), call, { wave: 1 });
    expect(inv!.plans![0].by).toBe("code");
    expect(inv!.agents!.map((a) => a.skill)).toEqual(["broken-links"]);
  });
});

describe("specialists", () => {
  it("run in parallel, each with only its skill's tools", async () => {
    const link = F("links", "Broken link: HTTP 404", "/products/beanie", "critical", `a[href="${O}/products/merino-scarf"]`);
    const meta = F("meta", "Missing meta description");
    const ship = F("commerce", "No shipping info reachable from the storefront", "/");
    const toolsByTask = new Map<string, string[]>();
    const call: ToolModelCall = async (o) => {
      await new Promise((r) => setTimeout(r, 120));
      if (o.task === "plan") {
        return answer({ assignments: userOf(o).findings.map((f: { findingId: string; specialist: string }) => ({ skill: f.specialist, findingIds: [f.findingId] })) });
      }
      toolsByTask.set(o.task!, o.tools.map((t) => t.name));
      return answer({ notes: [] });
    };
    const t0 = Date.now();
    const inv = await runSwarm([link, meta, ship], ctx(), call, { wave: 1 });
    const elapsed = Date.now() - t0;
    expect(inv!.agents).toHaveLength(3);
    // Plan (120 ms) + three specialists side by side (~120 ms), not one after another (360 ms).
    expect(elapsed).toBeLessThan(420);
    expect(toolsByTask.get("investigate:broken-links")!.sort()).toEqual(["check_link", "follow_redirects", "search_pages"]);
    expect(toolsByTask.get("investigate:trust-access")!.sort()).toEqual(["page_facts", "search_pages"]);
  });

  it("a specialist can't use another skill's tool", async () => {
    const meta = F("meta", "Missing meta description");
    let requests = 0;
    const call: ToolModelCall = async (o) => {
      if (o.task === "plan") return answer({ assignments: [{ skill: "seo-content", findingIds: [meta.id] }] });
      if (!o.messages.some((m) => m.role === "tool")) return tool("check_link", { url: `${O}/x` });
      return answer({ notes: [{ findingId: meta.id, note: "Checked the link.", usedSteps: [1] }] });
    };
    const inv = await runSwarm([meta], ctx(async () => (requests++, page("x"))), call, { wave: 1 });
    expect(inv!.steps[0]).toMatchObject({ tool: "check_link", ok: false });
    expect(requests).toBe(0);
    expect(inv!.notes).toEqual([]);
  });

  it("notes are re-pointed at the final report's findings", () => {
    const early = F("links", "Broken link: HTTP 404");
    const final = F("links", "Broken link: HTTP 404"); // same issue, new id after the second checker run
    expect(findingKey(early)).toBe(findingKey(final));
    const merged = mergeWaves(
      [{ inv: { notes: [{ findingId: early.id, note: "n", steps: [] }], steps: [], stopReason: "answered", stripped: [], agents: [] }, findings: [early] }],
      [final],
    );
    expect(merged!.notes[0].findingId).toBe(final.id);
  });
});

describe("runAudit with the swarm", () => {
  const render = (url: string, consoleErrors: string[] = []): RenderFacts => ({
    url,
    tier: 2,
    available: true,
    lcpMs: 1000,
    cls: 0,
    tbtMs: 0,
    pageWeightBytes: 1000,
    imageBytes: 0,
    thirdPartyScriptCount: 0,
    mobileOverflow: false,
    smallTapTargets: [],
    smallText: false,
    consoleErrors,
    renderedImages: [],
    renderedText: "",
  });
  const store: typeof fetch = async (u) => {
    const p = new URL(String(u)).pathname;
    if (p === "/robots.txt" || p === "/sitemap.xml") return new Response("", { status: 404 });
    if (p === "/") return page("Home page of the shop", `<a href="/products/merino-scarf">Merino Scarf</a><a href="/products/wool-scarf">Scarf</a>`);
    if (p === "/products/merino-scarf") return new Response("", { status: 404 });
    return page("Herringbone Wool Scarf");
  };

  it("wave 1 investigates while the browser is still rendering; wave 2 takes the render's findings", async () => {
    const events: string[] = [];
    const plans: string[][] = [];
    const call: ToolModelCall = async (o) => {
      const user = userOf(o);
      if (o.task === "plan") {
        plans.push(user.findings.map((f: { title: string }) => f.title));
        // Wave 1: the lead picks only the broken link; wave 2: everything offered.
        const picked = plans.length === 1 ? user.findings.filter((f: { title: string }) => f.title.startsWith("Broken link")) : user.findings;
        return answer({ assignments: picked.map((f: { findingId: string; specialist: string }) => ({ skill: f.specialist, findingIds: [f.findingId] })) });
      }
      events.push(`agent:${o.task}`);
      return answer({ notes: [] });
    };
    const report = await runAudit(O, {
      fetchFn: store,
      minIntervalMs: 0,
      callModel: null,
      callToolModel: call,
      renderPageFn: async (url) => {
        await new Promise((r) => setTimeout(r, 150));
        events.push("render-done");
        return render(url, new URL(url).pathname === "/" ? ["TypeError: x is undefined"] : []);
      },
    });
    // A specialist ran before the first render finished.
    expect(events.indexOf("agent:investigate:broken-links")).toBeLessThan(events.indexOf("render-done"));
    // Wave 2 saw only the finding the render added.
    expect(plans).toHaveLength(2);
    expect(plans[1]).toEqual(["JavaScript error on the page"]);
    expect(report.investigation!.agents!.map((a) => `${a.wave}:${a.skill}`)).toEqual(["1:broken-links", "2:page-health"]);
    expect(report.timings.some((t) => t.phase === "investigate")).toBe(true);
  });
});
