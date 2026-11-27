"use client";

import { forwardRef } from "react";
import type { Finding, FixDiff, InvestigationNoteData, VerifyState } from "./types";
import { InvestigationNote } from "./AgentTrace";

/**
 * One ranked finding. The number chip matches the pin on the store
 * preview. Clicking the card (or "Show on store") selects it. The
 * approve button only marks approval — Store Doctor never writes to
 * the store; "Re-verify" re-crawls the live page to prove the
 * merchant's change worked.
 */

interface Props {
  n: number;
  finding: Finding;
  explanation?: string;
  investigation?: InvestigationNoteData;
  fix?: FixDiff;
  approved: boolean;
  selected: boolean;
  verify?: VerifyState;
  /** Tier 2 evidence: the page at 390px, as a real phone renders it. */
  mobileShot?: string;
  onSelect: () => void;
  onApprove: () => void;
  onReverify: () => void;
}

const OUTCOME_LABEL = {
  fixed: "Fixed — verified on the live store",
  "still-there": "Still there — re-opened",
  unverified: "Couldn't verify",
} as const;

export const FindingCard = forwardRef<HTMLElement, Props>(function FindingCard(
  { n, finding: f, explanation, investigation, fix, approved, selected, verify, mobileShot, onSelect, onApprove, onReverify },
  ref,
) {
  const pages = f.affectedUrls.length;
  const done = verify?.state === "done" ? verify : null;
  const outcome = done?.outcome ?? null;
  // Still there: show the fresh evidence from the re-check.
  const evidence = outcome === "still-there" && done?.evidence?.length ? done.evidence : f.evidence;
  return (
    <article
      ref={ref}
      className={`card finding ${f.severity}${selected ? " selected" : ""}${outcome === "fixed" ? " verified" : ""}`}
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

      {done && (
        <p className={`verify-status ${done.outcome}`} role="status">
          <strong>{OUTCOME_LABEL[done.outcome]}</strong>
          <span className="small"> — {done.note}</span>
          {done.at && <span className="small muted"> ({new Date(done.at).toLocaleTimeString()})</span>}
        </p>
      )}

      <p>{explanation ?? f.detail}</p>
      {investigation && <InvestigationNote note={investigation.note} steps={investigation.steps} />}
      <p className="muted small">
        Impact {f.impact} — {f.impactReason}. Affects {pages} page{pages === 1 ? "" : "s"}.
      </p>
      <ul className="evidence">
        {evidence.slice(0, 3).map((e, i) => (
          <li key={i}>
            <span className="ev-url">{e.url.replace(/^https?:\/\//, "")}</span>
            {e.selector ? <code> {e.selector}</code> : null} — <strong>{e.measured}</strong> (Tier {e.tier})
          </li>
        ))}
      </ul>

      {mobileShot && (
        <details className="phone-shot" onClick={(ev) => ev.stopPropagation()}>
          <summary className="small">Phone view (390px) — what a shopper sees</summary>
          {/* eslint-disable-next-line @next/next/no-img-element -- data URL evidence, not an asset */}
          <img src={mobileShot} alt={`Screenshot of ${f.affectedUrls[0] ?? "the page"} at 390px wide`} width={195} />
        </details>
      )}

      <div className="card-actions" onClick={(ev) => ev.stopPropagation()}>
        <button type="button" className="secondary small" onClick={onSelect}>
          Show on store
        </button>
        <button
          type="button"
          className="secondary small"
          onClick={onReverify}
          disabled={verify?.state === "checking"}
          aria-busy={verify?.state === "checking"}
        >
          {verify?.state === "checking" ? "Re-checking the live page…" : outcome ? "Re-verify again" : "Re-verify on live store"}
        </button>
      </div>
      {verify?.state === "error" && (
        <p className="warning small" role="alert">
          {verify.error}
        </p>
      )}

      {fix && (
        <div className="fix" onClick={(ev) => ev.stopPropagation()}>
          <div className="diff">
            <div className="before">Before: {fix.before}</div>
            <div className="after">After: {fix.after}</div>
          </div>
          <p className="muted small">{fix.note}</p>
          {approved ? (
            <p className="small">
              Approved. Store Doctor never writes to your store — publish the change in Shopify, then
              Re-verify to prove it worked.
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
