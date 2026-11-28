"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Live audit progress. The crawl is parallel but polite per host, so an
 * audit takes about a minute; this shows exactly what's happening
 * instead of a spinner: the steps, a real progress bar while pages and
 * links are checked, the page being read, and the elapsed time.
 */

export interface ProgressEvent {
  phase: "discover" | "crawl" | "links" | "render" | "investigate" | "analyse";
  message: string;
  done?: number;
  total?: number;
  url?: string;
}

const STEPS: { phase: ProgressEvent["phase"]; label: string }[] = [
  { phase: "discover", label: "Find pages" },
  { phase: "crawl", label: "Read pages" },
  { phase: "links", label: "Check links" },
  { phase: "analyse", label: "Analyse & report" },
];

/** Render (Tier 2) sits between links and analysis; shown only if it runs. */
const ORDER: ProgressEvent["phase"][] = ["discover", "crawl", "links", "render", "investigate", "analyse"];

function pathOf(u?: string): string {
  if (!u) return "";
  try {
    const p = new URL(u);
    return p.pathname === "/" ? `${p.host}/` : p.pathname;
  } catch {
    return u;
  }
}

function useElapsed(startedAt: number): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function AuditLoader({ event, startedAt, storeUrl }: { event: ProgressEvent | null; startedAt: number; storeUrl: string }) {
  const elapsed = useElapsed(startedAt);
  const ref = useRef<HTMLElement>(null);
  // Bring the loader into view when the audit starts (it can sit below the fold).
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);
  const current = event?.phase ?? "discover";
  const steps =
    current === "render"
      ? [...STEPS.slice(0, 3), { phase: "render" as const, label: "Render key pages" }, STEPS[3]]
      : current === "investigate"
        ? [...STEPS.slice(0, 3), { phase: "investigate" as const, label: "Specialist agents (in parallel)" }, STEPS[3]]
        : STEPS;
  const at = ORDER.indexOf(current);
  const counted = event?.total !== undefined && event.total > 0 && event.done !== undefined;
  const pct = counted ? Math.round((event!.done! / event!.total!) * 100) : null;

  return (
    <section ref={ref} className="card loader" aria-live="polite" aria-busy="true">
      <div className="loader-head">
        <h2>Auditing {pathOf(storeUrl)}</h2>
        <span className="muted small tabular" aria-label="Elapsed time">
          {elapsed}
        </span>
      </div>

      <ol className="steps">
        {steps.map((s) => {
          const idx = ORDER.indexOf(s.phase);
          const state = idx < at ? "done" : idx === at ? "current" : "todo";
          return (
            <li key={s.phase} className={`step ${state}`}>
              <span className="dot" aria-hidden="true">
                {state === "done" ? "✓" : ""}
              </span>
              {s.label}
            </li>
          );
        })}
      </ol>

      <div
        className={`bar${pct === null ? " indeterminate" : ""}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        <span style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>

      <p className="loader-msg">
        <strong>{event?.message ?? "Starting…"}</strong>
        {event?.url && <span className="muted small"> — {pathOf(event.url)}</span>}
      </p>
      <p className="muted small">
        Parallel but polite: a few requests at a time to the store, one at a time to anyone else,
        robots.txt and rate limits respected. Every finding will come with evidence from the page.
      </p>
    </section>
  );
}
