/**
 * The live audit view: what streams while the audit runs. Fake store
 * (a fetch function) and a scripted model — never a real store.
 */

import { describe, it, expect } from "vitest";
import { runAudit } from "../lib/orchestrator";
import type { LiveEvent } from "../lib/live";
import { buildPreview, LIVE_PREVIEW_MAX_BYTES } from "../lib/live";
import { makeFinding } from "../lib/report";
import type { RenderFacts } from "../lib/render";
import type { ToolModelCall } from "../lib/model";
import { applyLive, EMPTY_LIVE } from "../app/components/liveState";

const O = "https://shop.example";
const html = (title: string, body = "") =>
  `<html><head><title>${title}</title><script>steal()</script></head><body onload="x()"><h1>${title}</h1>${body}</body></html>`;
const page = (title: string, body = "") => new Response(html(title, body), { headers: { "content-type": "text/html" } });

function store(seen: string[] = []): typeof fetch {
  return async (u) => {
    const p = new URL(String(u)).pathname;
    seen.push(p);
    if (p === "/robots.txt" || p === "/sitemap.xml") return new Response("", { status: 404 });
    if (p === "/") return page("Home page of the shop", `<a href="/products/merino-scarf">Merino Scarf</a><a href="/products/wool-scarf">Scarf</a><img src="/a.jpg">`);
    if (p === "/products/merino-scarf") return new Response("", { status: 404 });
    if (p.endsWith(".jpg")) return new Response("", { headers: { "content-length": "1000" } });
    return page("Herringbone Wool Scarf");
  };
}

describe("live audit events", () => {
  it("streams sanitized page previews, issues as found, then the ranked Tier 1 list", async () => {
    const events: LiveEvent[] = [];
    await runAudit(O, { fetchFn: store(), minIntervalMs: 0, skipRender: true, callModel: null, livePreviewIntervalMs: 0, onLive: (e) => events.push(e) });
    const pages = events.filter((e): e is Extract<LiveEvent, { type: "page" }> => e.type === "page");
    expect(pages.length).toBeGreaterThan(0);
    for (const p of pages) {
      expect(p.html).not.toMatch(/<script|steal\(\)|onload=/i);
      expect(p.html).toMatch(/script-src 'none'/);
    }
    // The home page's image without alt text is pinned while it's read.
    const home = pages.find((p) => new URL(p.url).pathname === "/")!;
    expect(home.marks.some((m) => /alt text/.test(m.title))).toBe(true);
    expect(home.html).toMatch(/data-sd=/);

    const adds = events.filter((e) => e.type === "findings" && e.mode === "add");
    expect(adds.length).toBeGreaterThan(0);
    // Store-wide checks (links, shipping info) never appear mid-crawl.
    for (const e of adds) if (e.type === "findings") expect(e.findings.every((f) => f.check !== "links" && f.check !== "commerce")).toBe(true);
    const ranked = events.find((e) => e.type === "findings" && e.mode === "replace");
    expect(ranked && ranked.type === "findings" && ranked.findings.some((f) => f.title.startsWith("Broken link"))).toBe(true);
  });

  it("costs the store no extra requests", async () => {
    const without: string[] = [];
    const withLive: string[] = [];
    await runAudit(O, { fetchFn: store(without), minIntervalMs: 0, skipRender: true, callModel: null });
    await runAudit(O, { fetchFn: store(withLive), minIntervalMs: 0, skipRender: true, callModel: null, onLive: () => {} });
    expect(withLive.sort()).toEqual(without.sort());
  });

  it("streams phone screenshots and the agents' plans and steps", async () => {
    const events: LiveEvent[] = [];
    const call: ToolModelCall = async (o) => {
      const user = JSON.parse(o.messages[1].content as string);
      if (o.task === "plan") {
        const link = user.findings.find((f: { title: string }) => f.title.startsWith("Broken link"));
        return { content: JSON.stringify({ assignments: link ? [{ skill: "broken-links", findingIds: [link.findingId] }] : [] }), toolCalls: [] };
      }
      if (!o.messages.some((m) => m.role === "tool")) return { content: null, toolCalls: [{ id: "a", name: "search_pages", arguments: '{"query":"merino scarf"}' }] };
      return { content: '{"notes":[]}', toolCalls: [] };
    };
    const render = (url: string): RenderFacts => ({
      url, tier: 2, available: true, lcpMs: 900, cls: 0, tbtMs: 0, pageWeightBytes: 1, imageBytes: 0, thirdPartyScriptCount: 0,
      mobileOverflow: false, smallTapTargets: [], smallText: false, consoleErrors: [], renderedImages: [], renderedText: "",
      mobileScreenshot: "data:image/jpeg;base64,AAAA",
    });
    await runAudit(O, { fetchFn: store(), minIntervalMs: 0, callModel: null, callToolModel: call, renderPageFn: async (u) => render(u), onLive: (e) => events.push(e) });
    expect(events.some((e) => e.type === "shot" && e.image.startsWith("data:image/jpeg"))).toBe(true);
    const plan = events.find((e) => e.type === "plan");
    expect(plan && plan.type === "plan" && plan.agents[0].label).toBe("Broken-link agent");
    const step = events.find((e) => e.type === "agent");
    expect(step && step.type === "agent" && step.tool).toBe("search_pages");
  });

  it("drops a preview too big to stream", () => {
    const f = makeFinding({ check: "meta", severity: "major", title: "t", detail: "d", evidence: [{ url: `${O}/`, measured: "m", tier: 1 }], affectedUrls: [`${O}/`], pageType: "home", linkedFromHomepage: false });
    expect(buildPreview(html("x", "y".repeat(LIVE_PREVIEW_MAX_BYTES + 10)), `${O}/`, `${O}/`, [f], "reading")).toBeNull();
    expect(buildPreview(html("x"), `${O}/`, `${O}/`, [f], "reading")).not.toBeNull();
  });
});

describe("live state (client)", () => {
  it("adds issues as found, replaces them with the ranked list, and shows the latest view", () => {
    let s = applyLive(EMPTY_LIVE, { type: "findings", mode: "add", findings: [{ id: "a", severity: "major", check: "meta", title: "A", page: "" }] });
    s = applyLive(s, { type: "findings", mode: "add", findings: [{ id: "b", severity: "minor", check: "images", title: "B", page: "" }] });
    expect(s.findings.map((f) => f.id)).toEqual(["a", "b"]);
    s = applyLive(s, { type: "findings", mode: "replace", findings: [{ id: "c", severity: "critical", check: "links", title: "C", page: "" }] });
    expect(s.findings.map((f) => f.id)).toEqual(["c"]);
    expect(s.ranked).toBe(true);
    s = applyLive(s, { type: "shot", url: `${O}/`, image: "data:image/jpeg;base64,AA" });
    expect(s.view?.kind).toBe("shot");
    s = applyLive(s, { type: "agent", label: "Broken-link agent", tool: "check_link", ok: true, evidence: "checked /x → HTTP 404" });
    expect(s.feed[0].text).toMatch(/404/);
  });
});
