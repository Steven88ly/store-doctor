"use client";

import { useRef, useState } from "react";
import { Workspace } from "./components/Workspace";
import { applyLive, EMPTY_LIVE, LiveAudit, type LiveState, type ProgressEvent } from "./components/LiveAudit";
import { readNdjson } from "./components/ndjson";
import type { AuditResponse } from "./components/types";

/**
 * Three screens (SPEC.md §1–2, DESIGN.md): the landing card (paste a
 * store URL → run), the live audit (the store on the left as it's read,
 * issues and agents on the right), then the workspace — store preview
 * on the left, ranked report on the right, every finding pinned.
 */

export default function Home() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AuditResponse | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const abort = useRef<AbortController | null>(null);

  async function handleAudit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    setProgress(null);
    setLive(EMPTY_LIVE);
    setStartedAt(Date.now());
    const controller = new AbortController();
    abort.current = controller;
    try {
      const res = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
        signal: controller.signal,
      });
      // Validation errors (bad URL, rate limit) arrive as plain JSON.
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Audit failed (${res.status})`);
      }
      // Otherwise: NDJSON — progress lines, then the report or an error.
      let finished = false;
      await readNdjson(res.body, (line) => {
        const msg = line as { type: string; error?: string; report?: AuditResponse } & ProgressEvent;
        if (msg.type === "progress") setProgress(msg);
        else if (msg.type === "page" || msg.type === "findings" || msg.type === "shot" || msg.type === "plan" || msg.type === "agent") {
          setLive((s) => applyLive(s, line as Record<string, unknown>));
        } else if (msg.type === "report" && msg.report) {
          finished = true;
          setReport(msg.report);
        } else if (msg.type === "error") {
          finished = true;
          setError(msg.error ?? "Audit failed.");
        }
      });
      if (!finished) throw new Error("The audit stopped before finishing — try again.");
    } catch (err) {
      // Cancelled by the user: back to the form, no error.
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Audit failed.");
    } finally {
      abort.current = null;
      setBusy(false);
    }
  }

  if (report) {
    return <Workspace report={report} onReset={() => setReport(null)} />;
  }
  if (busy) {
    return <LiveAudit storeUrl={url.trim()} startedAt={startedAt} progress={progress} live={live} onCancel={() => abort.current?.abort()} />;
  }

  return (
    <main>
      <h1>Store Doctor</h1>
      <p className="muted">
        Paste in a store URL. Get a ranked list of what&apos;s costing that merchant money — each
        finding with the exact evidence, pinned on the page where it lives.
      </p>

      <form className="card" onSubmit={handleAudit}>
        <label htmlFor="store-url" className="small">
          Store URL
        </label>
        <input
          id="store-url"
          type="url"
          placeholder="https://example-store.myshopify.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={busy}
          required
        />
        <button type="submit" disabled={!/^https?:\/\/\S+\.\S+/.test(url.trim()) || busy}>
          {busy ? "Auditing…" : "Run audit"}
        </button>
        <p className="muted small">
          Public storefront pages only — no login, no admin access, no customer data. Max 50 pages,
          a few polite requests at a time, robots.txt respected. You&apos;ll watch the store being read.
        </p>
      </form>

      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
