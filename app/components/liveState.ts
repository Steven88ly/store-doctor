/**
 * Live audit state on the client: the stream's live lines (lib/live.ts)
 * folded into what the live view shows. Plain TypeScript (no JSX), so
 * it's testable on its own.
 */

import type { Severity } from "./types";

export interface ProgressEvent {
  phase: "discover" | "crawl" | "links" | "render" | "investigate" | "analyse";
  message: string;
  done?: number;
  total?: number;
  url?: string;
}

export interface LiveFinding {
  id: string;
  severity: Severity;
  check: string;
  title: string;
  page: string;
}

export interface LivePage {
  url: string;
  html: string;
  marks: { n: number; severity: Severity; title: string }[];
  pageLevel: number[];
  reason: "reading" | "found";
}

export interface LiveFeedItem {
  key: number;
  kind: "plan" | "step";
  label: string;
  text: string;
  tool?: string;
  ok?: boolean;
}

export interface LiveState {
  /** What the left pane shows: the latest page preview or phone screenshot. */
  view: { kind: "page"; page: LivePage } | { kind: "shot"; url: string; image: string } | null;
  findings: LiveFinding[];
  ranked: boolean;
  shots: number;
  feed: LiveFeedItem[];
}

export const EMPTY_LIVE: LiveState = { view: null, findings: [], ranked: false, shots: 0, feed: [] };

let feedKey = 0;

/** Fold one stream line into the live state (pure; used by the page). */
export function applyLive(state: LiveState, msg: Record<string, unknown>): LiveState {
  switch (msg.type) {
    case "page": {
      const page = msg as unknown as LivePage;
      return { ...state, view: { kind: "page", page } };
    }
    case "findings": {
      const list = (msg.findings as LiveFinding[]) ?? [];
      if (msg.mode === "replace") return { ...state, findings: list, ranked: true };
      return { ...state, findings: [...state.findings, ...list].slice(0, 120) };
    }
    case "shot":
      return { ...state, view: { kind: "shot", url: String(msg.url), image: String(msg.image) }, shots: state.shots + 1 };
    case "plan": {
      const agents = (msg.agents as { label: string; findings: string[] }[]) ?? [];
      const lead = msg.by === "lead-agent" ? "Lead agent" : "Code (fallback)";
      const items: LiveFeedItem[] = agents.map((a) => ({
        key: ++feedKey,
        kind: "plan",
        label: lead,
        text: `→ ${a.label}: ${a.findings.join(" · ")}`,
      }));
      return { ...state, feed: [...items.reverse(), ...state.feed].slice(0, 30) };
    }
    case "agent": {
      const item: LiveFeedItem = {
        key: ++feedKey,
        kind: "step",
        label: String(msg.label),
        text: String(msg.evidence),
        tool: String(msg.tool),
        ok: Boolean(msg.ok),
      };
      return { ...state, feed: [item, ...state.feed].slice(0, 30) };
    }
    default:
      return state;
  }
}

