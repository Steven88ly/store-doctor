/**
 * Live progress (no dead air during the ~2-minute polite crawl): the
 * orchestrator reports structured progress, /api/audit streams it as
 * NDJSON (one JSON object per line), and the client reads the lines
 * even when network chunks split them.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildDemoStore } from "../demo-store/build.mjs";
import { startStaticServer } from "../demo-store/serve.mjs";
import { runAudit, AuditError, type AuditProgress } from "../lib/orchestrator";
import { createAuditStream } from "../lib/auditStream";
import { readNdjson } from "../app/components/ndjson";

describe("orchestrator progress", () => {
  let dir = "";
  let base = "";
  let close: () => Promise<void> = async () => {};
  const events: AuditProgress[] = [];

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "progress-"));
    const s = await startStaticServer(dir, 0);
    base = s.baseUrl;
    close = s.close;
    buildDemoStore(dir, base);
    await runAudit(base, { fetchFn: fetch, minIntervalMs: 0, skipRender: true, callModel: null, onProgress: (p) => events.push(p) });
  }, 60_000);
  afterAll(async () => {
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("goes through the phases in order", () => {
    const order = [...new Set(events.map((e) => e.phase))];
    expect(order).toEqual(["discover", "crawl", "links", "analyse"]);
  });

  it("counts crawled pages 1..n out of n, with the page being crawled", () => {
    const crawl = events.filter((e) => e.phase === "crawl" && e.done !== undefined);
    expect(crawl.length).toBe(38);
    expect(crawl.map((e) => e.done)).toEqual(Array.from({ length: 38 }, (_, i) => i + 1));
    expect(crawl.every((e) => e.total === 38)).toBe(true);
    expect(crawl[0].url).toMatch(/^http/);
  });

  it("counts link checks up to the total", () => {
    const links = events.filter((e) => e.phase === "links" && e.done !== undefined);
    expect(links.length).toBeGreaterThan(0);
    const last = links[links.length - 1];
    expect(last.done).toBe(last.total);
  });

  it("every event has a human message", () => {
    expect(events.every((e) => typeof e.message === "string" && e.message.length > 0)).toBe(true);
  });
});

async function drain(stream: ReadableStream<Uint8Array>): Promise<unknown[]> {
  const text = await new Response(stream).text();
  return text.trim().split("\n").map((l) => JSON.parse(l));
}

describe("createAuditStream (NDJSON)", () => {
  it("streams progress lines, then the report", async () => {
    const lines = await drain(
      createAuditStream(async (onProgress) => {
        onProgress({ phase: "discover", message: "Reading the sitemap…" });
        onProgress({ phase: "crawl", message: "Crawling", done: 1, total: 2, url: "https://s.example/" });
        return { ok: true } as never;
      }),
    );
    expect(lines).toEqual([
      { type: "progress", phase: "discover", message: "Reading the sitemap…" },
      { type: "progress", phase: "crawl", message: "Crawling", done: 1, total: 2, url: "https://s.example/" },
      { type: "report", report: { ok: true } },
    ]);
  });

  it("sends an AuditError's message (written for users)", async () => {
    const lines = await drain(
      createAuditStream(async () => {
        throw new AuditError("This store's robots.txt asks crawlers not to visit it.");
      }),
    );
    expect(lines).toEqual([{ type: "error", error: "This store's robots.txt asks crawlers not to visit it." }]);
  });

  it("hides other errors' messages (they can carry store data)", async () => {
    const lines = await drain(
      createAuditStream(async () => {
        throw new Error("ECONNRESET https://shop.example/secret");
      }),
    );
    expect(lines).toEqual([{ type: "error", error: "Audit failed — try again." }]);
  });
});

describe("readNdjson (client)", () => {
  it("reassembles lines split across chunks and skips blanks", async () => {
    const enc = new TextEncoder();
    const chunks = ['{"type":"progress","mes', 'sage":"a"}\n\n{"type":"rep', 'ort","report":1}\n'];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode(ch));
        c.close();
      },
    });
    const seen: unknown[] = [];
    await readNdjson(body, (obj) => seen.push(obj));
    expect(seen).toEqual([{ type: "progress", message: "a" }, { type: "report", report: 1 }]);
  });
});
