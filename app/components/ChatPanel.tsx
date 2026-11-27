"use client";

import { useRef, useState } from "react";
import type { DisplayItem } from "./displayItems";
import type { AgentStep, ChatAction, ModelUsage } from "./types";
import { AgentSteps } from "./AgentTrace";

/**
 * Ask about the report. Answers come from the report's cards only, and
 * pass the same number + claim guards as the summary (lib/chat.ts).
 * The agent may investigate with read-only tools (check a link, read a
 * page, re-verify) and shows each step it took. Suggested actions are
 * buttons; it can never change the store.
 */

interface Turn {
  role: "user" | "assistant";
  content: string;
  actions?: ChatAction[];
  stripped?: number;
  steps?: AgentStep[];
  error?: boolean;
}

/** Client-side cap; the server also rate-limits per IP. */
export const MAX_QUESTIONS = 20;

const SUGGESTIONS = ["What should I fix first?", "Is the scarf link still broken?", "Is my checkout broken?"];

export function ChatPanel({
  storeUrl,
  pageIndex,
  items,
  onSelect,
  onReverify,
  onUsage,
}: {
  storeUrl: string;
  pageIndex: { url: string; title: string | null }[];
  items: DisplayItem[];
  onSelect: (n: number) => void;
  onReverify: (n: number) => void;
  onUsage: (u: ModelUsage[]) => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const asked = turns.filter((t) => t.role === "user").length;
  const left = MAX_QUESTIONS - asked;

  const cards = items.slice(0, 40).map((item) => {
    const f = item.kind === "group" ? item.lead : item.finding;
    return {
      n: item.n,
      pages: item.kind === "group" ? new Set(item.members.flatMap((m) => m.affectedUrls)).size || item.members.length : 1,
      finding: {
        id: f.id,
        check: f.check,
        severity: item.severity,
        title: (item.kind === "group" ? item.title : f.title).slice(0, 300),
        detail: f.detail.slice(0, 1000),
        evidence: f.evidence.slice(0, 3).map((e) => ({ ...e, measured: e.measured.slice(0, 500) })),
        affectedUrls: f.affectedUrls.slice(0, 5),
      },
    };
  });

  async function ask(q: string) {
    const text = q.trim();
    if (!text || busy || left <= 0) return;
    const history = turns.filter((t) => !t.error).map((t) => ({ role: t.role, content: t.content.slice(0, 2000) }));
    setTurns((t) => [...t, { role: "user", content: text }]);
    setQuestion("");
    setBusy(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storeUrl,
          pageIndex: pageIndex.slice(0, 60).map((p) => ({ url: p.url, title: p.title?.slice(0, 200) ?? null })),
          question: text.slice(0, 500),
          history: history.slice(-12),
          cards,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Chat failed (${res.status})`);
      if (Array.isArray(data.usage)) onUsage(data.usage);
      setTurns((t) => [
        ...t,
        { role: "assistant", content: data.answer, actions: data.actions ?? [], stripped: (data.stripped ?? []).length, steps: data.steps ?? [] },
      ]);
    } catch (err) {
      setTurns((t) => [...t, { role: "assistant", content: err instanceof Error ? err.message : "Chat failed.", error: true }]);
    } finally {
      setBusy(false);
      requestAnimationFrame(() => logRef.current?.scrollTo({ top: logRef.current.scrollHeight }));
    }
  }

  const canReverify = (n: number) => items[n - 1]?.kind === "single";

  return (
    <details className="card chat" onClick={(e) => e.stopPropagation()}>
      <summary>
        <strong>Ask about this report</strong>
        <span className="muted small"> — it can read the report and check your store (read-only); every answer is checked like the summary</span>
      </summary>

      <div className="chat-log" ref={logRef} aria-live="polite">
        {turns.length === 0 && (
          <div className="chat-suggestions">
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="secondary small" onClick={() => void ask(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`chat-turn ${t.role}${t.error ? " error" : ""}`}>
            {t.steps && t.steps.length > 0 && (
              <details className="chat-steps">
                <summary className="muted small">
                  Checked {t.steps.length} thing{t.steps.length === 1 ? "" : "s"} to answer
                </summary>
                <AgentSteps steps={t.steps} />
              </details>
            )}
            <p>{t.content}</p>
            {t.actions && t.actions.length > 0 && (
              <div className="chat-actions">
                {t.actions.map((a) =>
                  a.type === "reverify" && !canReverify(a.n) ? null : (
                    <button
                      key={`${a.type}${a.n}`}
                      type="button"
                      className="secondary small"
                      onClick={() => (a.type === "select" ? onSelect(a.n) : onReverify(a.n))}
                    >
                      {a.type === "select" ? `Show #${a.n}` : `Re-verify #${a.n}`}
                    </button>
                  ),
                )}
              </div>
            )}
            {!!t.stripped && (
              <p className="muted small">
                {t.stripped} sentence{t.stripped === 1 ? "" : "s"} removed — not backed by a finding.
              </p>
            )}
          </div>
        ))}
        {busy && <p className="muted small">Looking into it — reading the report and checking the store if needed…</p>}
      </div>

      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <input
          type="text"
          value={question}
          maxLength={500}
          placeholder={left > 0 ? "e.g. Why does card 1 matter?" : "Question limit reached for this audit"}
          disabled={busy || left <= 0}
          onChange={(e) => setQuestion(e.target.value)}
          aria-label="Question about the report"
        />
        <button type="submit" disabled={busy || left <= 0 || !question.trim()}>
          Ask
        </button>
      </form>
      <p className="muted small">{left} of {MAX_QUESTIONS} questions left for this audit.</p>
    </details>
  );
}
