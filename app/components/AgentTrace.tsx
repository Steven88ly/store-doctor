"use client";

import type { AgentStep, SwarmAgentData } from "./types";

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

/**
 * The audit's agent swarm: who planned the work (the lead agent, or code
 * as the fallback), then each specialist — what it was given, how long
 * it took, and every tool call it made.
 */
export function AgentSwarm({
  plans,
  agents,
  cardOf,
}: {
  plans: { wave: 1 | 2; by: "lead-agent" | "code"; reason?: string }[];
  agents: SwarmAgentData[];
  /** Report card number for a finding id (for "card 3"). */
  cardOf: (findingId: string) => number | null;
}) {
  if (agents.length === 0) return null;
  const notes = agents.reduce((n, a) => n + a.notes, 0);
  const calls = agents.reduce((n, a) => n + a.steps.length, 0);
  return (
    <details className="usage swarm small" onClick={(e) => e.stopPropagation()}>
      <summary>
        <strong>Agent swarm</strong>
        <span className="muted">
          {" "}
          — {agents.length} specialist agent{agents.length === 1 ? "" : "s"} in parallel, {calls} tool call{calls === 1 ? "" : "s"}, {notes} note{notes === 1 ? "" : "s"} kept
        </span>
      </summary>
      {plans.map((p) => (
        <p key={p.wave} className="muted">
          Wave {p.wave} ({p.wave === 1 ? "while the browser rendered" : "findings from the browser"}): planned by{" "}
          {p.by === "lead-agent" ? "the lead agent" : "code (fallback)"}
          {p.reason ? ` — ${p.reason}` : ""}
        </p>
      ))}
      <ul className="swarm-agents">
        {agents.map((a, i) => {
          const cards = a.findingIds.map(cardOf).filter((n): n is number => n !== null);
          return (
            <li key={i}>
              <strong>{a.label}</strong>{" "}
              <span className="muted">
                wave {a.wave} · {cards.length ? `card${cards.length === 1 ? "" : "s"} ${cards.join(", ")}` : "no cards"} · {(a.ms / 1000).toFixed(1)}s ·{" "}
                {a.notes} note{a.notes === 1 ? "" : "s"}
                {a.stopReason === "answered" ? "" : ` · stopped: ${a.stopReason}`}
              </span>
              <AgentSteps steps={a.steps} />
            </li>
          );
        })}
      </ul>
    </details>
  );
}
