"use client";

import type { AgentStep } from "./types";

/**
 * What an agent did, step by step — the evidence behind its note or
 * answer. Each line is a tool result, not the model's words.
 */
export function AgentSteps({ steps }: { steps: AgentStep[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="agent-steps small">
      {steps.map((s) => (
        <li key={s.n} className={s.ok ? undefined : "refused"}>
          <code>{s.tool}</code> {s.evidence}
        </li>
      ))}
    </ol>
  );
}

/** An investigation note on a finding card. */
export function InvestigationNote({ note, steps }: { note: string; steps: AgentStep[] }) {
  return (
    <div className="investigation" onClick={(e) => e.stopPropagation()}>
      <p className="small">
        <strong>Investigated:</strong> {note}
      </p>
      <details>
        <summary className="muted small">How it found this ({steps.length} tool call{steps.length === 1 ? "" : "s"})</summary>
        <AgentSteps steps={steps} />
      </details>
    </div>
  );
}
