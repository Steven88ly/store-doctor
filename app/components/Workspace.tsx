"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FindingCard } from "./FindingCard";
import { StorePreview } from "./StorePreview";
import type { AuditResponse, Finding, PageMark, VerifyState } from "./types";

/**
 * The audit workspace: store preview on the left, ranked report on
 * the right. A finding's number is its rank; it's the same on the
 * card and on the pin. Selecting either side selects the other.
 */

const norm = (u: string) => u.replace(/\/+$/, "");

/**
 * Marks for one page: one per evidence item there, else page-level.
 * Findings verified fixed get no pin — the live page no longer has them.
 */
function marksFor(page: string, findings: Finding[], hidden: Set<string> = new Set()): PageMark[] {
  const out: PageMark[] = [];
  findings.forEach((f, i) => {
    if (hidden.has(f.id)) return;
    const n = i + 1;
    const here = f.evidence.filter((e) => norm(e.url) === page);
    if (here.length > 0) {
      for (const e of here) out.push({ n, selector: e.selector, severity: f.severity, title: f.title });
    } else if (f.affectedUrls.some((u) => norm(u) === page)) {
      out.push({ n, severity: f.severity, title: f.title });
    }
  });
  return out;
}

/** The page to show for a finding: its first evidence URL. */
const pageOf = (f: Finding, fallback: string) => norm(f.evidence[0]?.url ?? f.affectedUrls[0] ?? fallback);

export function Workspace({ report, onReset }: { report: AuditResponse; onReset: () => void }) {
  const pages = useMemo(() => {
    const list = (report.pages ?? []).map(norm);
    for (const f of report.findings) for (const u of f.affectedUrls) if (!list.includes(norm(u))) list.push(norm(u));
    return list.length ? list : [norm(report.url)];
  }, [report]);

  // Tier 2: phone screenshots by page, and a one-line timing summary.
  const shotByUrl = useMemo(
    () => new Map((report.renders ?? []).filter((r) => r.mobileScreenshot).map((r) => [norm(r.url), r.mobileScreenshot!])),
    [report.renders],
  );
  const timings = useMemo(() => {
    const ok = (report.renders ?? []).filter((r) => r.available && typeof r.lcpMs === "number");
    if (ok.length === 0) return null;
    const lcps = ok.map((r) => r.lcpMs! / 1000);
    return {
      pages: ok.length,
      lcpMin: Math.min(...lcps).toFixed(1),
      lcpMax: Math.max(...lcps).toFixed(1),
      clsMax: Math.max(...ok.map((r) => r.cls ?? 0)).toFixed(2),
    };
  }, [report.renders]);
  const [verify, setVerify] = useState<Record<string, VerifyState>>({});
  // Bumped per page after a re-check, so the preview re-fetches the live page.
  const [versions, setVersions] = useState<Record<string, number>>({});
  const verifiedFixed = useMemo(
    () =>
      new Set(
        Object.entries(verify)
          .filter(([, v]) => v.state === "done" && v.outcome === "fixed")
          .map(([id]) => id),
      ),
    [verify],
  );

  const pageCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pages) m.set(p, new Set(marksFor(p, report.findings, verifiedFixed).map((x) => x.n)).size);
    return m;
  }, [pages, report.findings, verifiedFixed]);

  const [selectedN, setSelectedN] = useState<number | null>(report.findings.length ? 1 : null);
  const [currentUrl, setCurrentUrl] = useState(() =>
    report.findings[0] ? pageOf(report.findings[0], report.url) : pages[0],
  );
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const cards = useRef(new Map<number, HTMLElement>());

  const marks = useMemo(
    () => marksFor(currentUrl, report.findings, verifiedFixed),
    [currentUrl, report.findings, verifiedFixed],
  );

  /** Re-crawl the finding's pages on the live store and record the outcome. */
  const reverify = useCallback(
    async (f: Finding) => {
      setVerify((v) => ({ ...v, [f.id]: { state: "checking" } }));
      try {
        const res = await fetch("/api/reverify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            storeUrl: report.url,
            findings: [
              {
                id: f.id,
                check: f.check,
                title: f.title,
                severity: f.severity,
                evidence: f.evidence.slice(0, 5),
                affectedUrls: f.affectedUrls.slice(0, 5),
              },
            ],
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `Re-check failed (${res.status})`);
        const r = (data.results as { findingId: string; outcome: "fixed" | "still-there" | "unverified"; note: string; evidence?: Finding["evidence"] }[]).find(
          (x) => x.findingId === f.id,
        );
        if (!r) throw new Error("Re-check returned no result.");
        setVerify((v) => ({
          ...v,
          [f.id]: { state: "done", outcome: r.outcome, note: r.note, evidence: r.evidence, at: data.checkedAt },
        }));
        // Show the live page as it is now.
        setVersions((prev) => {
          const next = { ...prev };
          for (const u of f.affectedUrls) next[norm(u)] = (next[norm(u)] ?? 0) + 1;
          return next;
        });
      } catch (err) {
        setVerify((v) => ({ ...v, [f.id]: { state: "error", error: err instanceof Error ? err.message : "Re-check failed." } }));
      }
    },
    [report.url],
  );

  // Select from the report: jump the preview to the finding's page
  // unless the current page already shows it.
  const selectFromReport = useCallback(
    (n: number) => {
      setSelectedN(n);
      const f = report.findings[n - 1];
      if (f && !marksFor(currentUrl, [f]).length) setCurrentUrl(pageOf(f, report.url));
    },
    [currentUrl, report],
  );

  // Select from the preview: scroll the matching card into view.
  const selectFromPreview = useCallback((n: number) => setSelectedN(n), []);
  useEffect(() => {
    if (selectedN !== null) cards.current.get(selectedN)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedN]);

  const onPageChange = useCallback((url: string) => setCurrentUrl(norm(url)), []);

  const count = (s: string) => report.findings.filter((f) => f.severity === s).length;
  const critical = count("critical");
  const major = count("major");
  const host = (() => {
    try {
      return new URL(report.url).host;
    } catch {
      return report.url;
    }
  })();

  return (
    <div className="workspace">
      <header className="topbar">
        <div className="topbar-title">
          <span className="wordmark">Store Doctor</span>
          <span className="muted small">{host}</span>
        </div>
        <div className="topbar-stats">
          <strong>
            {report.findings.length} issues — {critical} critical, {major} major
          </strong>
          <span className="muted small">
            {report.pagesCrawled} pages crawled
            {report.pagesUnreachable.length > 0 && `, ${report.pagesUnreachable.length} unreachable`}
          </span>
          <span className="pill-note small">
            {report.renderAvailable ? "Tier 2 render included" : "Tier 2 render unavailable — Tier 1 facts only"}
          </span>
          {report.mode === "raw" && <span className="pill-note small">Raw findings mode — AI synthesis unavailable</span>}
        </div>
        <button type="button" onClick={onReset}>
          New audit
        </button>
      </header>

      <div className="panes">
        <StorePreview
          pages={pages}
          pageCounts={pageCounts}
          currentUrl={currentUrl}
          marks={marks}
          version={versions[currentUrl] ?? 0}
          selectedN={selectedN}
          onPageChange={onPageChange}
          onSelect={selectFromPreview}
        />

        <section className="report" aria-label="Audit report">
          {(report.summary.length > 0 || report.warnings.length > 0 || timings) && (
            <div className="card">
              {report.summary.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
              {timings && (
                <p className="small">
                  <strong>Real-browser timings</strong> across {timings.pages} key page{timings.pages === 1 ? "" : "s"}:
                  largest content painted in {timings.lcpMin}–{timings.lcpMax}s; worst layout shift {timings.clsMax}.
                </p>
              )}
              {report.warnings.length > 0 && <p className="muted small">{report.warnings.join(" ")}</p>}
            </div>
          )}
          {report.findings.length === 0 && (
            <div className="card">
              <h2>No issues found</h2>
              <p className="muted">Every checker passed on the {report.pagesCrawled} pages crawled.</p>
            </div>
          )}
          {report.findings.map((f, i) => {
            const n = i + 1;
            return (
              <FindingCard
                key={f.id}
                ref={(el) => {
                  if (el) cards.current.set(n, el);
                  else cards.current.delete(n);
                }}
                n={n}
                finding={f}
                explanation={report.explanations[f.id]}
                mobileShot={
                  f.evidence.some((e) => e.tier === 2) ? shotByUrl.get(norm(f.affectedUrls[0] ?? "")) : undefined
                }
                fix={report.fixes.find((d) => d.findingId === f.id)}
                approved={approved.has(f.id)}
                selected={selectedN === n}
                verify={verify[f.id]}
                onSelect={() => selectFromReport(n)}
                onApprove={() => setApproved(new Set([...approved, f.id]))}
                onReverify={() => {
                  selectFromReport(n);
                  void reverify(f);
                }}
              />
            );
          })}
        </section>
      </div>
    </div>
  );
}
