/**
 * Real public stores (sprint): bot walls, password pages, rate limits
 * and refused link checks must never turn into findings — a page the
 * store kept *us* out of isn't broken for shoppers. Fake fetch only.
 */

import { describe, it, expect } from "vitest";
import { runAudit, AuditError } from "../lib/orchestrator";

const O = "https://shop.example";

const page = (title: string, body = "") =>
  new Response(
    `<html><head><title>${title} — a long enough page title</title><meta name="description" content="A perfectly fine meta description for this page that is long enough to pass every length check we have."></head><body><h1>${title}</h1>${body}</body></html>`,
    { headers: { "content-type": "text/html" } },
  );

const CHALLENGE = `<html><head><title>Just a moment...</title></head><body><div id="challenge-platform"></div></body></html>`;

function store(routes: Record<string, () => Response>, log: string[] = []) {
  const fn: typeof fetch = async (u, init) => {
    const url = new URL(String(u));
    log.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.origin !== O) return new Response("", { status: 200 });
    const r = routes[url.pathname];
    if (r) return r();
    if (url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml") return new Response("", { status: 404 });
    return new Response("not found", { status: 404 });
  };
  return fn;
}

const audit = (fetchFn: typeof fetch) => runAudit(O, { fetchFn, minIntervalMs: 0, skipRender: true, callModel: null });

describe("bot walls", () => {
  it("a store that only serves challenge pages fails clearly instead of reporting bogus findings", async () => {
    const fn = store({
      "/": () => new Response(CHALLENGE, { status: 403, headers: { "content-type": "text/html", "cf-mitigated": "challenge" } }),
    });
    await expect(audit(fn)).rejects.toThrow(/bot protection/);
  });

  it("a 200 challenge page is recognised too", async () => {
    const fn = store({ "/": () => new Response(CHALLENGE, { headers: { "content-type": "text/html" } }) });
    await expect(audit(fn)).rejects.toThrow(AuditError);
  });

  it("challenged pages mid-crawl are skipped with a warning, not reported as down", async () => {
    const fn = store({
      "/": () => page("Home", `<a href="/products/a">A</a><a href="/products/walled">W</a>`),
      "/products/a": () => page("A"),
      "/products/walled": () => new Response(CHALLENGE, { status: 403, headers: { "content-type": "text/html" } }),
    });
    const report = await audit(fn);
    expect(report.pages).not.toContain(`${O}/products/walled`);
    expect(report.pagesUnreachable).toEqual([]);
    expect(report.findings.some((f) => f.affectedUrls.includes(`${O}/products/walled`))).toBe(false);
    expect(report.findings.some((f) => /walled/.test(JSON.stringify(f.evidence)))).toBe(false);
    expect(report.warnings.some((w) => /bot protection/.test(w))).toBe(true);
  });
});

describe("password-protected stores", () => {
  it("a store that redirects to /password fails with a clear message", async () => {
    const fn = store({
      "/": () => new Response(null, { status: 302, headers: { location: "/password" } }),
      "/password": () => page("Opening soon"),
    });
    await expect(audit(fn)).rejects.toThrow(/password-protected/);
  });
});

describe("rate limiting", () => {
  it("a store that keeps answering 429 stops the crawl early, honestly", async () => {
    let n = 0;
    const fn = store({
      "/": () => page("Home", Array.from({ length: 10 }, (_, i) => `<a href="/pages/p${i}">P${i}</a>`).join("")),
    });
    const limited: typeof fetch = async (u, init) => {
      const p = new URL(String(u)).pathname;
      if (p.startsWith("/pages/")) {
        return ++n > 2 ? new Response("", { status: 429, headers: { "retry-after": "0" } }) : page(p);
      }
      return fn(u, init);
    };
    const report = await audit(limited);
    expect(report.warnings.some((w) => /rate-limiting/.test(w))).toBe(true);
    expect(report.findings.filter((f) => f.check === "links")).toEqual([]);
  });
});

describe("link checks", () => {
  it("a link to a page already crawled reuses its status — no second request", async () => {
    const log: string[] = [];
    const fn = store(
      {
        "/": () => page("Home", `<a href="/pages/about">About</a>`),
        "/pages/about": () => page("About", `<a href="/">Home</a>`),
      },
      log,
    );
    await audit(fn);
    expect(log.filter((l) => l === "HEAD /pages/about")).toEqual([]);
    expect(log.filter((l) => l === "HEAD /")).toEqual([]);
  });

  it("refused (403) and rate-limited (429) link checks are not broken links", async () => {
    const fn = store({
      "/": () => page("Home", `<a href="https://social.example/x">Social</a><a href="https://other.example/y">Other</a>`),
    });
    const wrapped: typeof fetch = async (u, init) => {
      const host = new URL(String(u)).host;
      if (host === "social.example") return new Response("", { status: 403 });
      if (host === "other.example") return new Response("", { status: 429 });
      return fn(u, init);
    };
    const report = await audit(wrapped);
    expect(report.findings.filter((f) => f.check === "links")).toEqual([]);
  });

  it("falls back to GET when a server doesn't support HEAD", async () => {
    const methods: string[] = [];
    const fn = store({ "/": () => page("Home", `<a href="https://nohead.example/z">Z</a>`) });
    const wrapped: typeof fetch = async (u, init) => {
      if (new URL(String(u)).host === "nohead.example") {
        methods.push(init?.method ?? "GET");
        return new Response("", { status: init?.method === "HEAD" ? 405 : 200 });
      }
      return fn(u, init);
    };
    const report = await audit(wrapped);
    expect(methods).toEqual(["HEAD", "GET"]);
    expect(report.findings.filter((f) => f.check === "links")).toEqual([]);
  });
});

describe("timings", () => {
  it("reports wall-clock per phase", async () => {
    const report = await audit(store({ "/": () => page("Home") }));
    const phases = report.timings.map((t) => t.phase);
    expect(phases).toEqual(expect.arrayContaining(["discover", "crawl", "links", "synthesize", "fixes", "total"]));
    expect(report.aiUsage).toEqual([]);
  });
});

describe("re-verify behind a bot wall", () => {
  it("a page the store now walls off is 'unverified', never 'fixed'", async () => {
    const { reverifyOnStore } = await import("../lib/reverify");
    const { makeFinding } = await import("../lib/report");
    const finding = makeFinding({
      check: "meta",
      severity: "major",
      title: "Missing meta description",
      detail: "",
      evidence: [{ url: `${O}/products/a`, measured: "no meta description", tier: 1 }],
      affectedUrls: [`${O}/products/a`],
      pageType: "product",
      linkedFromHomepage: false,
    });
    const fn = store({
      "/products/a": () => new Response(CHALLENGE, { status: 403, headers: { "content-type": "text/html" } }),
    });
    const [r] = await reverifyOnStore([finding], { storeUrl: O, fetchFn: fn, minIntervalMs: 0 });
    expect(r.outcome).toBe("unverified");
  });
});
