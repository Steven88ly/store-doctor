"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Severity } from "./types";

/**
 * The audit, live. Instead of a loader: the store on the left — the page
 * the crawler is reading right now (a sanitized preview, pins on what's
 * wrong), then what a phone shows in the real browser — and on the right
 * the issues as they're found and the agents at work. When the report is
 * ready the full workspace takes over.
 */

import type { LivePage, LiveState, ProgressEvent } from "./liveState";

export { applyLive, EMPTY_LIVE, type LiveState, type ProgressEvent } from "./liveState";

const STEPS: { phase: ProgressEvent["phase"]; label: string }[] = [
  { phase: "discover", label: "Find pages" },
  { phase: "crawl", label: "Read pages" },
  { phase: "links", label: "Check links" },
  { phase: "render", label: "Real browser" },
  { phase: "investigate", label: "Agents" },
  { phase: "analyse", label: "Report" },
];
const ORDER = STEPS.map((s) => s.phase);

const SEV_COLOR: Record<Severity, string> = { critical: "#b91c1c", major: "#b45309", minor: "#57534e" };

const pathOf = (u?: string) => {
  if (!u) return "";
  try {
    const p = new URL(u);
    return p.pathname === "/" ? "Home" : p.pathname;
  } catch {
    return u;
  }
};

function useElapsed(startedAt: number): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const FRAME_CSS = `
[data-sd]{outline:3px solid var(--sd-color);outline-offset:3px;border-radius:2px;animation:sd-pulse 1.2s ease-out 2}
@keyframes sd-pulse{0%{outline-offset:12px;outline-color:transparent}100%{outline-offset:3px}}
#sd-layer{position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none}
#sd-layer .sd-pin{position:absolute;min-width:24px;height:24px;padding:0 6px;border-radius:999px;border:2px solid #fff;color:#fff;
  font:600 12px/20px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.35);transform:translate(-40%,-60%) scale(0);
  animation:sd-pop 300ms ease-out forwards}
@keyframes sd-pop{to{transform:translate(-40%,-60%) scale(1)}}
@media (prefers-reduced-motion: reduce){[data-sd],#sd-layer .sd-pin{animation:none;transform:translate(-40%,-60%)}}
a,button{cursor:default}`;

/** One page preview with its pins; it scrolls to the first pin, or skims down like a reader would. */
function LiveFrame({ page }: { page: LivePage }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const onLoad = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.head || !doc.body) return;
    const style = doc.createElement("style");
    style.textContent = FRAME_CSS;
    doc.head.appendChild(style);
    const layer = doc.createElement("div");
    layer.id = "sd-layer";
    doc.body.appendChild(layer);
    doc.addEventListener("click", (ev) => ev.preventDefault(), true);
    const win = doc.defaultView!;
    const byN = new Map(page.marks.map((m) => [m.n, m]));
    let first: Element | null = null;
    doc.querySelectorAll("[data-sd]").forEach((el) => {
      const ns = (el.getAttribute("data-sd") ?? "").split(",").map(Number).filter((n) => byN.has(n));
      if (ns.length === 0) return;
      const sev = ns.map((n) => byN.get(n)!.severity).sort((a, b) => ["critical", "major", "minor"].indexOf(a) - ["critical", "major", "minor"].indexOf(b))[0];
      (el as HTMLElement).style.setProperty("--sd-color", SEV_COLOR[sev]);
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      first ??= el;
      const pin = doc.createElement("span");
      pin.className = "sd-pin";
      pin.textContent = "!";
      pin.style.background = SEV_COLOR[sev];
      pin.style.left = `${r.left + win.scrollX}px`;
      pin.style.top = `${r.top + win.scrollY}px`;
      layer.appendChild(pin);
    });
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const target = first as Element | null;
    setTimeout(() => {
      if (target) target.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
      else if (!reduce) win.scrollTo({ top: Math.min(doc.body.scrollHeight * 0.35, 900), behavior: "smooth" });
    }, 250);
  }, [page]);

  return (
    <iframe
      ref={frame}
      title={`Live preview of ${pathOf(page.url)}`}
      sandbox="allow-same-origin"
      referrerPolicy="no-referrer"
      srcDoc={page.html}
      onLoad={onLoad}
    />
  );
}

export function LiveAudit({
  storeUrl,
  startedAt,
  progress,
  live,
  onCancel,
}: {
  storeUrl: string;
  startedAt: number;
  progress: ProgressEvent | null;
  live: LiveState;
  onCancel: () => void;
}) {
  const elapsed = useElapsed(startedAt);
  const current = progress?.phase ?? "discover";
  const at = ORDER.indexOf(current);
  const pct = progress?.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : null;
  const host = (() => {
    try {
      return new URL(storeUrl).host;
    } catch {
      return storeUrl;
    }
  })();
  const critical = live.findings.filter((f) => f.severity === "critical").length;
  const major = live.findings.filter((f) => f.severity === "major").length;
  const view = live.view;
  // Same issue on many pages: one line with a page count, so the list moves
  // instead of repeating itself. Newest first until the ranked list arrives.
  const groups: { key: string; severity: Severity; title: string; pages: string[]; last: number }[] = [];
  live.findings.forEach((f, i) => {
    const g = groups.find((x) => x.title === f.title && x.severity === f.severity);
    if (g) {
      g.pages.push(f.page);
      g.last = i;
    } else groups.push({ key: f.id, severity: f.severity, title: f.title, pages: [f.page], last: i });
  });
  const shown = live.ranked ? groups : [...groups].sort((a, b) => b.last - a.last);

  return (
    <div className="workspace live">
      <header className="topbar">
        <div className="topbar-title">
          <span className="wordmark">Store Doctor</span>
          <span className="muted small">{host}</span>
        </div>
        <ol className="steps live-steps" aria-label="Audit steps">
          {STEPS.map((s, i) => {
            const state = i < at ? "done" : i === at ? "current" : "todo";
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
        <span className="muted small tabular" aria-label="Elapsed time">
          {elapsed}
        </span>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </header>
      <div className={`bar live-bar${pct === null ? " indeterminate" : ""}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
        <span style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>

      <div className="panes">
        <section className="preview" aria-label="Live store view">
          <div className="preview-bar live-now" aria-live="polite">
            <span className="live-dot" aria-hidden="true" />
            <span className="small">
              {view?.kind === "shot" ? (
                <>
                  <strong>Real browser, phone view</strong> · {pathOf(view.url)}
                </>
              ) : view?.kind === "page" ? (
                <>
                  <strong>{view.page.reason === "found" ? "Found here" : "Reading"}</strong> · {pathOf(view.page.url)}
                  {view.page.marks.length > 0 && (
                    <span className="muted">
                      {" "}
                      · {view.page.marks.length} issue{view.page.marks.length === 1 ? "" : "s"} on this page
                    </span>
                  )}
                </>
              ) : (
                <strong>{progress?.message ?? "Starting…"}</strong>
              )}
            </span>
          </div>
          <div className="frame-wrap live-frame">
            {view?.kind === "page" ? (
              <>
                <LiveFrame key={`${view.page.url}#${view.page.reason}#${view.page.marks.length}`} page={view.page} />
                <span className="scanline" aria-hidden="true" />
              </>
            ) : view?.kind === "shot" ? (
              <div className="phone-stage">
                <div className="phone" key={view.url}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={view.image} alt={`Phone screenshot of ${pathOf(view.url)}`} />
                </div>
              </div>
            ) : (
              <p className="frame-msg muted">{progress?.message ?? "Connecting to the store…"}</p>
            )}
          </div>
        </section>

        <section className="report live-report" aria-label="Found so far">
          <div className="card live-head">
            <p className="loader-msg">
              <strong>{progress?.message ?? "Starting…"}</strong>
            </p>
            <p className="small">
              <strong className="tabular">{live.findings.length}</strong> issue{live.findings.length === 1 ? "" : "s"} so far
              {critical > 0 && <span className="sev-text critical"> · {critical} critical</span>}
              {major > 0 && <span className="sev-text major"> · {major} major</span>}
              <span className="muted"> · {live.ranked ? "ranked by impact" : "newest first, ranked at the end"}</span>
            </p>
          </div>

          {live.feed.length > 0 && (
            <div className="card live-agents">
              <p className="small">
                <strong>Agents at work</strong>
              </p>
              <ul className="live-feed small">
                {live.feed.slice(0, 8).map((f) => (
                  <li key={f.key} className={`pop${f.ok === false ? " refused" : ""}`}>
                    <span className="muted">{f.label}</span> {f.tool && <code>{f.tool}</code>} {f.text}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <ul className="live-list">
            {shown.slice(0, 40).map((g) => (
              <li key={g.key} className="card live-finding pop">
                <span className={`sev-dot ${g.severity}`} aria-label={g.severity} />
                <span className="live-title">{g.title}</span>
                {g.pages.length > 1 ? (
                  <span key={g.pages.length} className="count-pill small pop tabular">
                    {g.pages.length} pages
                  </span>
                ) : (
                  <span className="muted small">{pathOf(g.pages[0])}</span>
                )}
              </li>
            ))}
          </ul>
          {live.findings.length === 0 && <p className="muted small">Issues show up here the moment a checker finds one.</p>}
        </section>
      </div>
    </div>
  );
}
