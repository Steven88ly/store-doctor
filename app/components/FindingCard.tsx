"use client";

import { forwardRef } from "react";
import type { Finding, FixDiff } from "./types";

/**
 * One ranked finding. The number chip matches the pin on the store
 * preview. Clicking the card (or "Show on store") selects it; the
 * approve button only marks approval — nothing is ever applied.
 */

interface Props {
  n: number;
  finding: Finding;
  explanation?: string;
  fix?: FixDiff;
  approved: boolean;
  selected: boolean;
  onSelect: () => void;
  onApprove: () => void;
}

export const FindingCard = forwardRef<HTMLElement, Props>(function FindingCard(
  { n, finding: f, explanation, fix, approved, selected, onSelect, onApprove },
  ref,
) {
  const pages = f.affectedUrls.length;
  return (
    <article
      ref={ref}
      className={`card finding ${f.severity}${selected ? " selected" : ""}`}
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
    >
      <div className="finding-head">
        <span className={`num ${f.severity}`} aria-label={`Finding ${n}`}>
          {n}
        </span>
        <span className={`badge ${f.severity}`}>{f.severity}</span>
        <h3>{f.title}</h3>
      </div>
      <p>{explanation ?? f.detail}</p>
      <p className="muted small">
        Impact {f.impact} — {f.impactReason}. Affects {pages} page{pages === 1 ? "" : "s"}.
      </p>
      <ul className="evidence">
        {f.evidence.slice(0, 3).map((e, i) => (
          <li key={i}>
            <span className="ev-url">{e.url.replace(/^https?:\/\//, "")}</span>
            {e.selector ? <code> {e.selector}</code> : null} — <strong>{e.measured}</strong> (Tier {e.tier})
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="secondary small"
        onClick={(ev) => {
          ev.stopPropagation();
          onSelect();
        }}
      >
        Show on store
      </button>
      {fix && (
        <div className="fix" onClick={(ev) => ev.stopPropagation()}>
          <div className="diff">
            <div className="before">Before: {fix.before}</div>
            <div className="after">After: {fix.after}</div>
          </div>
          <p className="muted small">{fix.note}</p>
          {approved ? (
            <p className="small">
              Approved — re-verification runs on the next audit. A fix that can&apos;t be verified is
              reported as unverified, never as done.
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
