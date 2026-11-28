"use client";

import { useRef, useState } from "react";
import { Workspace } from "./components/Workspace";
import { applyLive, EMPTY_LIVE, LiveAudit, type LiveState, type ProgressEvent } from "./components/LiveAudit";
import { readNdjson } from "./components/ndjson";
import { Trace } from "./components/Trace";
import type { AuditResponse } from "./components/types";

/**
 * Three screens (SPEC.md §1–2, DESIGN.md): the landing card (paste a
 * store URL → run), the live audit (the store on the left as it's read,
 * issues and agents on the right), then the workspace — store preview
 * on the left, ranked report on the right, every finding pinned.
 */

/** People paste bare hosts ("shop.example.com"); assume https. */
function normalize(raw: string): string {
  const t = raw.trim();
  if (!t) return "";
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
}

function hostOf(u: string): string {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}

export default function Home() {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AuditResponse | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [live, setLive] = useState<LiveState>(EMPTY_LIVE);
  const abort = useRef<AbortController | null>(null);
  const target = normalize(url);
  const valid = /^https?:\/\/\S+\.\S+/.test(target);

  async function handleAudit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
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
        body: JSON.stringify({ url: target }),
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
    return <LiveAudit storeUrl={target} startedAt={startedAt} progress={progress} live={live} onCancel={() => abort.current?.abort()} />;
  }

  return (
    <main className="landing">
      <header className="landing-top">
        <span className="wordmark">Store Doctor</span>
      </header>

      <div className="landing-center">
        <h1 className="greeting">What&apos;s costing this store money?</h1>

        <form className={`composer${error ? " has-error" : ""}`} onSubmit={handleAudit}>
          <Trace ready={valid} />
          <label htmlFor="store-url" className="visually-hidden">
            Store URL
          </label>
          <input
            id="store-url"
            type="text"
            inputMode="url"
            autoComplete="url"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="Paste a store link, like https://shop.example.com"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (error) setError(null);
            }}
            disabled={busy}
            aria-describedby="composer-help"
            aria-invalid={error ? true : undefined}
            required
          />
          <div className="composer-row">
            <span className="composer-note">Checks up to 50 public pages</span>
            <button type="submit" className="send" disabled={!valid || busy} aria-label="Run audit">
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
                <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </form>

        <p id="composer-help" className={`composer-help${error ? " warning" : ""}`} role={error ? "alert" : undefined} aria-live="polite">
          {error ?? (valid ? `Ready to audit ${hostOf(target)}` : "")}
        </p>
      </div>

      <footer className="landing-foot">
        Public storefront pages only. No login, no admin access, no customer data. Requests are polite and
        robots.txt is respected.
      </footer>
    </main>
  );
}
