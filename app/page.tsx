"use client";

import { useState } from "react";
import { Workspace } from "./components/Workspace";
import { AuditLoader, type ProgressEvent } from "./components/AuditLoader";
import { readNdjson } from "./components/ndjson";
import type { AuditResponse } from "./components/types";

/**
 * Two screens (SPEC.md §1–2, DESIGN.md): the landing card (paste a
 * store URL → run), then the workspace — store preview on the left,
 * ranked report on the right, every finding pinned where it lives.
 */

export default function Home() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AuditResponse | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [startedAt, setStartedAt] = useState(0);

  async function handleAudit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    setProgress(null);
    setStartedAt(Date.now());
    try {
      const res = await fetch("/api/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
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
        else if (msg.type === "report" && msg.report) {
          finished = true;
          setReport(msg.report);
        } else if (msg.type === "error") {
          finished = true;
          setError(msg.error ?? "Audit failed.");
        }
      });
      if (!finished) throw new Error("The audit stopped before finishing — try again.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Audit failed.");
    } finally {
      setBusy(false);
    }
  }

  if (report) {
    return <Workspace report={report} onReset={() => setReport(null)} />;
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
          1 request per second, robots.txt respected.
        </p>
      </form>

      {busy && <AuditLoader event={progress} startedAt={startedAt} storeUrl={url.trim()} />}
      {error && (
        <p className="warning" role="alert">
          {error}
        </p>
      )}
    </main>
  );
}
