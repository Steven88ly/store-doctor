"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FindingCard } from "./FindingCard";
import { StorePreview } from "./StorePreview";
import type { AuditResponse, Finding, PageMark } from "./types";

/**
 * The audit workspace: store preview on the left, ranked report on
 * the right. A finding's number is its rank; it's the same on the
 * card and on the pin. Selecting either side selects the other.
 */

const norm = (u: string) => u.replace(/\/+$/, "");

/** Marks for one page: one per evidence item there, else page-level. */
function marksFor(page: string, findings: Finding[]): PageMark[] {
  const out: PageMark[] = [];
  findings.forEach((f, i) => {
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

  const pageCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of pages) m.set(p, new Set(marksFor(p, report.findings).map((x) => x.n)).size);
    return m;
  }, [pages, report.findings]);

  const [selectedN, setSelectedN] = useState<number | null>(report.findings.length ? 1 : null);
  const [currentUrl, setCurrentUrl] = useState(() =>
    report.findings[0] ? pageOf(report.findings[0], report.url) : pages[0],
  );
  const [approved, setApproved] = useState<Set<string>>(new Set());
  const cards = useRef(new Map<number, HTMLElement>());

  const marks = useMemo(() => marksFor(currentUrl, report.findings), [currentUrl, report.findings]);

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
          selectedN={selectedN}
          onPageChange={onPageChange}
          onSelect={selectFromPreview}
        />

        <section className="report" aria-label="Audit report">
          {(report.summary.length > 0 || report.warnings.length > 0) && (
            <div className="card">
              {report.summary.map((line, i) => (
                <p key={i}>{line}</p>
              ))}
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
                fix={report.fixes.find((d) => d.findingId === f.id)}
                approved={approved.has(f.id)}
                selected={selectedN === n}
                onSelect={() => selectFromReport(n)}
                onApprove={() => setApproved(new Set([...approved, f.id]))}
              />
            );
          })}
        </section>
      </div>
    </div>
  );
}
