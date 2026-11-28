"use client";

import type { ModelUsage } from "./types";

/**
 * Where the time went and what the AI cost: wall-clock per audit phase
 * (links and the real-browser render overlap), then every model call
 * with latency, tokens and a list-price cost estimate.
 */

const LABEL: Record<string, string> = {
  discover: "Find pages",
  crawl: "Read pages",
  links: "Check links",
  render: "Real browser (parallel with links)",
  investigate: "Agent swarm (parallel with browser + summary)",
  synthesize: "AI summary",
  fixes: "Fix drafts",
  total: "Total",
};

/** "plan" → "Lead agent (plan)", "investigate:broken-links" → "Agent: broken-links". */
const taskLabel = (t: string) => (t === "plan" ? "Lead agent (plan)" : t.startsWith("investigate:") ? `Agent: ${t.slice(12)}` : t);

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const usd = (n: number) => (n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

export function AiUsagePanel({ timings, usage }: { timings?: { phase: string; ms: number }[]; usage: ModelUsage[] }) {
  if (!timings?.length && usage.length === 0) return null;
  const tokens = usage.reduce((n, u) => n + u.inputTokens + u.outputTokens, 0);
  const cost = usage.reduce((n, u) => n + u.estCostUsd, 0);
  const total = timings?.find((t) => t.phase === "total");

  return (
    <details className="usage small" onClick={(e) => e.stopPropagation()}>
      <summary>
        <strong>Speed & AI usage</strong>
        <span className="muted">
          {" "}
          — {total ? `audit took ${secs(total.ms)}` : ""}
          {total && usage.length ? " · " : ""}
          {usage.length ? `${usage.length} model call${usage.length === 1 ? "" : "s"}, ${tokens.toLocaleString()} tokens, ~${usd(cost)}` : ""}
        </span>
      </summary>
      {timings && timings.length > 0 && (
        <table className="usage-table">
          <tbody>
            {timings.map((t) => (
              <tr key={t.phase} className={t.phase === "total" ? "total" : undefined}>
                <td>{LABEL[t.phase] ?? t.phase}</td>
                <td className="tabular">{secs(t.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {usage.length > 0 && (
        <table className="usage-table">
          <thead>
            <tr>
              <th>Task</th>
              <th>Model</th>
              <th>Latency</th>
              <th>Tokens in / out</th>
              <th>Est. cost</th>
            </tr>
          </thead>
          <tbody>
            {usage.map((u, i) => (
              <tr key={i} className={u.ok ? undefined : "failed"}>
                <td>{taskLabel(u.task)}{u.ok ? "" : " (failed)"}</td>
                <td>{u.model}</td>
                <td className="tabular">{secs(u.latencyMs)}</td>
                <td className="tabular">
                  {u.inputTokens.toLocaleString()} / {u.outputTokens.toLocaleString()}
                </td>
                <td className="tabular">{usd(u.estCostUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {usage.length > 0 && (
        <p className="muted">Cost is an estimate from list prices. The AI only writes explanations and drafts — every finding comes from code.</p>
      )}
    </details>
  );
}
