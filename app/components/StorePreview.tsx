"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PageMark, Severity, SnapshotResponse } from "./types";

/**
 * Left pane: a sanitized snapshot of one store page with every
 * finding outlined and pinned with its number.
 *
 * The snapshot renders in <iframe srcdoc sandbox="allow-same-origin">
 * with NO allow-scripts: the store's own code never runs, but this
 * component can still reach into the document to draw outlines and
 * pins (see lib/snapshot.ts for the server-side sanitising).
 */

interface Props {
  pages: string[];
  pageCounts: Map<string, number>;
  currentUrl: string;
  marks: PageMark[];
  /** Bumped after a re-verify: re-fetch the live page instead of using the cache. */
  version: number;
  selectedN: number | null;
  onPageChange: (url: string) => void;
  onSelect: (n: number) => void;
}

const SEV_COLOR: Record<Severity, string> = { critical: "#b91c1c", major: "#b45309", minor: "#57534e" };
const SEV_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };

const FRAME_CSS = `
[data-sd]{outline:3px solid var(--sd-color);outline-offset:3px;border-radius:2px}
[data-sd].sd-selected{outline-width:5px;box-shadow:0 0 0 9999px rgba(20,18,16,.18)}
#sd-layer{position:absolute;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none}
#sd-layer .sd-pin{position:absolute;pointer-events:auto;cursor:pointer;min-width:26px;height:26px;padding:0 7px;
  border-radius:999px;border:2px solid #fff;color:#fff;font:600 13px/22px system-ui,sans-serif;text-align:center;white-space:nowrap;
  box-shadow:0 1px 4px rgba(0,0,0,.35);transform:translate(-40%,-60%)}
#sd-layer .sd-pin.sd-selected{transform:translate(-40%,-60%) scale(1.25)}
a,button{cursor:default}`;

const label = (u: string) => {
  try {
    const p = new URL(u).pathname;
    return p === "/" || p === "" ? "Home" : p;
  } catch {
    return u;
  }
};

const numbersOf = (el: Element) =>
  (el.getAttribute("data-sd") ?? "")
    .split(",")
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

export function StorePreview({ pages, pageCounts, currentUrl, marks, version, selectedN, onPageChange, onSelect }: Props) {
  const cache = useRef(new Map<string, SnapshotResponse>());
  const frame = useRef<HTMLIFrameElement>(null);
  const [snap, setSnap] = useState<SnapshotResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState<number[]>([]); // located but zero-size
  const [loadedAt, setLoadedAt] = useState(0);
  const markByN = useRef(new Map<number, PageMark>());
  markByN.current = new Map(marks.map((m) => [m.n, m]));

  // Fetch (or reuse) the snapshot for the current page.
  const marksKey = marks.map((m) => `${m.n}:${m.selector ?? ""}`).join("|");
  useEffect(() => {
    let cancelled = false;
    const key = `${currentUrl}#${version}#${marksKey}`;
    const cached = cache.current.get(key);
    setError(null);
    setHidden([]);
    if (cached) {
      setSnap(cached);
      return;
    }
    setSnap(null);
    fetch("/api/snapshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: currentUrl, marks: marks.map(({ n, selector }) => ({ n, selector })) }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Preview unavailable.");
        return data as SnapshotResponse;
      })
      .then((data) => {
        if (cancelled) return;
        cache.current.set(key, data);
        setSnap(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Preview unavailable.");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUrl, marksKey, version]);

  /** Place pins at each marked element's document position. */
  const layout = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    const layer = doc.getElementById("sd-layer");
    if (!layer) return;
    layer.replaceChildren();
    const win = doc.defaultView!;
    const zeroSize: number[] = [];
    const placed = new Set<number>();
    doc.querySelectorAll("[data-sd]").forEach((el) => {
      const ns = numbersOf(el).filter((n) => markByN.current.has(n));
      if (ns.length === 0) return;
      const top = ns
        .map((n) => markByN.current.get(n)!)
        .sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.n - b.n)[0];
      (el as HTMLElement).style.setProperty("--sd-color", SEV_COLOR[top.severity]);
      el.classList.toggle("sd-selected", selectedN !== null && ns.includes(selectedN));
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) {
        ns.forEach((n) => zeroSize.push(n));
        return;
      }
      const pin = doc.createElement("span");
      pin.className = `sd-pin${selectedN !== null && ns.includes(selectedN) ? " sd-selected" : ""}`;
      pin.textContent = ns.filter((n) => !placed.has(n)).join(" · ") || ns.join(" · ");
      ns.forEach((n) => placed.add(n));
      pin.style.background = SEV_COLOR[top.severity];
      pin.style.left = `${r.left + win.scrollX}px`;
      pin.style.top = `${r.top + win.scrollY}px`;
      pin.setAttribute("data-n", String(top.n));
      pin.title = ns.map((n) => `#${n} ${markByN.current.get(n)?.title ?? ""}`).join("\n");
      layer.appendChild(pin);
    });
    const onlyHidden = zeroSize.filter((n) => !placed.has(n));
    setHidden((prev) => (prev.join() === onlyHidden.join() ? prev : onlyHidden));
  }, [selectedN]);

  // Listeners attached inside the frame outlive renders, so they call
  // through refs to always see the latest selection and callbacks.
  const latest = useRef({ layout, onSelect, onPageChange, pages });
  latest.current = { layout, onSelect, onPageChange, pages };

  // Wire up the document once it has loaded.
  const onLoad = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.head || !doc.body) return;
    const style = doc.createElement("style");
    style.textContent = FRAME_CSS;
    doc.head.appendChild(style);
    const layer = doc.createElement("div");
    layer.id = "sd-layer";
    doc.body.appendChild(layer);

    doc.addEventListener(
      "click",
      (ev) => {
        const target = ev.target as Element | null;
        const pin = target?.closest?.(".sd-pin");
        if (pin) {
          ev.preventDefault();
          latest.current.onSelect(Number(pin.getAttribute("data-n")));
          return;
        }
        const marked = target?.closest?.("[data-sd]");
        const a = target?.closest?.("a");
        if (a || target?.closest?.("form, button")) ev.preventDefault();
        if (marked) {
          latest.current.onSelect(numbersOf(marked)[0]);
          return;
        }
        if (a) {
          const href = (a as HTMLAnchorElement).href.replace(/\/+$/, "");
          if (latest.current.pages.includes(href)) latest.current.onPageChange(href);
        }
      },
      true,
    );
    doc.addEventListener("submit", (ev) => ev.preventDefault(), true);
    const relayout = () => latest.current.layout();
    doc.defaultView?.addEventListener("resize", relayout);
    doc.querySelectorAll("img").forEach((img) => img.addEventListener("load", relayout));
    relayout();
    // Fonts and late images shift things; settle twice more.
    setTimeout(relayout, 300);
    setTimeout(relayout, 1200);
    // Scroll to the selected finding now that the page exists.
    setLoadedAt(Date.now());
  }, []);

  // Selection changes: re-mark and scroll the element into view.
  useEffect(() => {
    layout();
    const doc = frame.current?.contentDocument;
    if (!doc || selectedN === null) return;
    const el = [...doc.querySelectorAll("[data-sd]")].find((e) => numbersOf(e).includes(selectedN));
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [selectedN, loadedAt, layout]);

  const pageLevel = [...(snap?.pageLevel ?? []), ...hidden]
    .map((n) => markByN.current.get(n))
    .filter((m): m is PageMark => !!m)
    .sort((a, b) => a.n - b.n);

  return (
    <section className="preview" aria-label="Store preview">
      <div className="preview-bar">
        <label htmlFor="page-picker" className="small muted">
          Page
        </label>
        <select id="page-picker" value={currentUrl} onChange={(e) => onPageChange(e.target.value)}>
          {pages.map((p) => (
            <option key={p} value={p}>
              {label(p)}
              {pageCounts.get(p) ? ` — ${pageCounts.get(p)} issue${pageCounts.get(p) === 1 ? "" : "s"}` : ""}
            </option>
          ))}
        </select>
        <a className="small muted" href={currentUrl} target="_blank" rel="noopener noreferrer">
          Open live ↗
        </a>
      </div>

      {pageLevel.length > 0 && (
        <div className="page-level">
          <span className="small muted">Not visible on the page:</span>
          {pageLevel.map((m) => (
            <button
              key={m.n}
              type="button"
              className={`chip ${m.severity}${selectedN === m.n ? " selected" : ""}`}
              onClick={() => onSelect(m.n)}
            >
              <span className={`num ${m.severity}`}>{m.n}</span> {m.title}
            </button>
          ))}
        </div>
      )}

      <div className="frame-wrap">
        {error ? (
          <p className="frame-msg">
            Preview unavailable for this page ({error}). The evidence is on the right.
          </p>
        ) : !snap ? (
          <p className="frame-msg muted">Loading preview…</p>
        ) : (
          <iframe
            ref={frame}
            key={`${currentUrl}#${version}#${marksKey}`}
            title={`Preview of ${label(currentUrl)}`}
            sandbox="allow-same-origin"
            referrerPolicy="no-referrer"
            srcDoc={snap.html}
            onLoad={onLoad}
          />
        )}
      </div>
    </section>
  );
}
