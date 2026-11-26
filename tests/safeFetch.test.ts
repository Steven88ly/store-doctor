/**
 * SSRF via redirects (security pass, finding 1): every hop of every
 * request the app makes is re-checked against a URL policy. fetch's
 * own redirect following would let a public URL bounce the server to
 * an internal one (e.g. the cloud metadata service).
 */

import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { safeFetch, BlockedUrlError, crawlPolicy, publicOnly } from "../lib/urlGuard";
import { PoliteFetcher } from "../lib/crawl";
import { runAudit } from "../lib/orchestrator";

const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });

describe("safeFetch", () => {
  it("follows allowed redirects hop by hop with redirect: manual", async () => {
    const seen: string[] = [];
    const fake: typeof fetch = async (u, init) => {
      seen.push(String(u));
      expect(init?.redirect).toBe("manual");
      return String(u).endsWith("/a") ? redirect("/b") : new Response("ok");
    };
    const res = await safeFetch("https://shop.example/a", {}, { fetchFn: fake, policy: publicOnly });
    expect(await res.text()).toBe("ok");
    expect(seen).toEqual(["https://shop.example/a", "https://shop.example/b"]);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data",
    "http://localhost:8080/",
    "http://10.0.0.5/",
    "http://[::1]/",
    "file:///etc/passwd",
  ])("refuses a redirect to %s without requesting it", async (target) => {
    const seen: string[] = [];
    const fake: typeof fetch = async (u) => {
      seen.push(String(u));
      return redirect(target);
    };
    await expect(safeFetch("https://shop.example/", {}, { fetchFn: fake, policy: publicOnly })).rejects.toBeInstanceOf(
      BlockedUrlError,
    );
    expect(seen).toEqual(["https://shop.example/"]);
  });

  it("refuses the first URL too when the policy says no", async () => {
    const fake: typeof fetch = async () => new Response("should not be called");
    await expect(safeFetch("http://127.0.0.1/", {}, { fetchFn: fake, policy: publicOnly })).rejects.toBeInstanceOf(
      BlockedUrlError,
    );
  });

  it("stops after 3 redirects", async () => {
    let n = 0;
    const fake: typeof fetch = async () => redirect(`https://shop.example/${++n}`);
    await expect(safeFetch("https://shop.example/", {}, { fetchFn: fake, policy: publicOnly })).rejects.toThrow(
      /too many redirects/i,
    );
    expect(n).toBe(4);
  });

  it("keeps HEAD as HEAD across a redirect", async () => {
    const methods: string[] = [];
    const fake: typeof fetch = async (u, init) => {
      methods.push(init?.method ?? "GET");
      return String(u).endsWith("/a") ? redirect("/b", 301) : new Response(null, { status: 200 });
    };
    await safeFetch("https://shop.example/a", { method: "HEAD" }, { fetchFn: fake, policy: publicOnly });
    expect(methods).toEqual(["HEAD", "HEAD"]);
  });
});

describe("crawlPolicy", () => {
  it("allows the audited store's own origin even when it isn't public (fixtures, already vetted at the route)", () => {
    const p = crawlPolicy("http://127.0.0.1:4321");
    expect(p(new URL("http://127.0.0.1:4321/products/x"))).toBe(true);
    expect(p(new URL("http://127.0.0.1:9999/"))).toBe(false); // another local service
    expect(p(new URL("http://169.254.169.254/"))).toBe(false);
    expect(p(new URL("https://cdn.shopify.com/x.png"))).toBe(true); // public third party
  });
});

describe("crawler — redirects can't reach internal services", () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  });

  const listen = async (handler: http.RequestListener) => {
    const s = http.createServer(handler);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const a = s.address();
    return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  };

  it("a store page that 302s to another local service is never followed", async () => {
    const internalHits: string[] = [];
    const internal = await listen((req, res) => {
      internalHits.push(req.url ?? "");
      res.end("secret");
    });
    const store = await listen((req, res) => {
      const p = (req.url ?? "/").split("?")[0];
      if (p === "/robots.txt" || p === "/sitemap.xml") {
        res.writeHead(404);
        return res.end();
      }
      if (p === "/products/trap") {
        res.writeHead(302, { location: `${internal}/admin` });
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><title>Home</title></head><body><a href="/products/trap">Trap</a>
<img src="/products/trap"></body></html>`);
    });

    const report = await runAudit(store, { fetchFn: fetch, minIntervalMs: 0, skipRender: true, callModel: null });
    expect(internalHits).toEqual([]);
    // The trap page is reported, not silently dropped.
    expect(report.pagesUnreachable.some((u) => u.endsWith("/products/trap"))).toBe(true);
  });

  it("links and images pointing at internal services are never requested (review N1)", async () => {
    const internalHits: string[] = [];
    const internal = await listen((req, res) => {
      internalHits.push(`${req.method} ${req.url}`);
      res.end("secret");
    });
    const store = await listen((req, res) => {
      const p = (req.url ?? "/").split("?")[0];
      if (p === "/robots.txt" || p === "/sitemap.xml") {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<html><head><title>Home</title></head><body>
<a href="${internal}/admin">Internal</a>
<a href="http://169.254.169.254/latest/meta-data/">Metadata</a>
<img src="${internal}/probe.png"></body></html>`);
    });
    await runAudit(store, { fetchFn: fetch, minIntervalMs: 0, skipRender: true, callModel: null });
    expect(internalHits).toEqual([]);
  });

  it("PoliteFetcher never retries a blocked URL", async () => {
    let calls = 0;
    const fake: typeof fetch = async () => {
      calls++;
      return redirect("http://169.254.169.254/");
    };
    const f = new PoliteFetcher(fake, 0, 1000, crawlPolicy("https://shop.example"));
    await expect(f.fetch("https://shop.example/")).rejects.toBeInstanceOf(BlockedUrlError);
    expect(calls).toBe(1);
  });
});
