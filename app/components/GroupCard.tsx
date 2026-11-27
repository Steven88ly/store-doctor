"use client";

import { forwardRef } from "react";
import type { Finding, FixDiff, InvestigationNoteData, Severity } from "./types";
import { InvestigationNote } from "./AgentTrace";

/**
 * One card for the same issue on many pages ("Image missing alt text ·
 * 30 pages"). The number chip matches the pin on every affected page.
 * The full page list expands; picking a page jumps the preview there.
 */

interface Props {
  n: number;
  title: string;
  severity: Severity;
  members: Finding[];
  explanation?: string;
  investigation?: InvestigationNoteData;
  fix?: FixDiff;
  approved: boolean;
  selected: boolean;
  onSelect: () => void;
  onPick: (f: Finding) => void;
  onApprove: () => void;
}

const pathOf = (u: string) => {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
};

export const GroupCard = forwardRef<HTMLElement, Props>(function GroupCard(
  { n, title, severity, members, explanation, investigation, fix, approved, selected, onSelect, onPick, onApprove },
  ref,
) {
  const lead = members[0];
  const pages = new Set(members.flatMap((m) => m.affectedUrls)).size;
  return (
    <article
      ref={ref}
      className={`card finding group ${severity}${selected ? " selected" : ""}`}
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
    >
      <div className="finding-head">
        <span className={`num ${severity}`} aria-label={`Finding ${n}`}>
          {n}
        </span>
        <span className={`badge ${severity}`}>{severity}</span>
        <h3>
          {title} <span className="group-count">· {pages} pages</span>
        </h3>
      </div>

      <p>{explanation ?? lead.detail}</p>
      {investigation && <InvestigationNote note={investigation.note} steps={investigation.steps} />}
      <p className="muted small">
        Impact up to {lead.impact} — {lead.impactReason}. The same issue on {pages} pages, grouped into one
        finding.
      </p>
      <ul className="evidence">
        {members.slice(0, 3).map((m) => {
          const e = m.evidence[0];
          return (
            <li key={m.id}>
              <span className="ev-url">{e.url.replace(/^https?:\/\//, "")}</span>
              {e.selector ? <code> {e.selector}</code> : null} — <strong>{e.measured}</strong> (Tier {e.tier})
            </li>
          );
        })}
      </ul>

      <details className="group-pages" onClick={(ev) => ev.stopPropagation()}>
        <summary className="small">All {pages} pages</summary>
        <ul>
          {members.map((m) => (
            <li key={m.id}>
              <button type="button" className="link-button small" onClick={() => onPick(m)}>
                {pathOf(m.affectedUrls[0] ?? "")}
              </button>
              <span className="muted small"> — {m.evidence[0]?.measured}</span>
            </li>
          ))}
        </ul>
      </details>

      <div className="card-actions" onClick={(ev) => ev.stopPropagation()}>
        <button type="button" className="secondary small" onClick={onSelect}>
          Show on store
        </button>
        <span className="muted small">
          No one-click re-verify for groups: re-checking {pages} pages at one request a second takes minutes — re-run
          the audit instead.
        </span>
      </div>

      {fix && (
        <div className="fix" onClick={(ev) => ev.stopPropagation()}>
          <div className="diff">
            <div className="before">Before: {fix.before}</div>
            <div className="after">After: {fix.after}</div>
          </div>
          <p className="muted small">
            {fix.note} Shown for {pathOf(fix.target)}; each page needs its own.
          </p>
          {approved ? (
            <p className="small">
              Approved. Store Doctor never writes to your store — publish the change in Shopify, then re-verify.
            </p>
          ) : (
            <button type="button" className="secondary small" onClick={onApprove}>
              Approve fix
            </button>
          )}
        </div>
      )}
    </article>
  );
});
