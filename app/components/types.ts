/** Client-side shapes of the /api/audit and /api/snapshot responses. */

export type Severity = "critical" | "major" | "minor";

export interface FindingEvidence {
  url: string;
  selector?: string;
  measured: string;
  tier: 1 | 2;
}

export interface Finding {
  id: string;
  check: string;
  severity: Severity;
  title: string;
  detail: string;
  evidence: FindingEvidence[];
  affectedUrls: string[];
  pageType: string;
  impact: number;
  impactReason: string;
  fixKind: string | null;
  status: string;
}

export interface FixDiff {
  findingId: string;
  kind: string;
  target: string;
  before: string;
  after: string;
  source: "model" | "deterministic";
  note: string;
  approved: boolean;
  verified: boolean;
}

export interface AuditResponse {
  url: string;
  mode: "agent" | "raw";
  pagesCrawled: number;
  pages: string[];
  pagesUnreachable: string[];
  findings: Finding[];
  /** Same issue on several pages (deterministic grouping by the synthesizer). */
  groups?: { key: string; findingIds: string[] }[];
  summary: string[];
  explanations: Record<string, string>;
  fixes: FixDiff[];
  renderAvailable: boolean;
  /** Tier 2 measurements per rendered page (absent in older reports). */
  renders?: RenderSummary[];
  warnings: string[];
  /** Wall-clock per phase (links and render overlap). Absent in older reports. */
  timings?: { phase: string; ms: number }[];
  /** Every model call the audit made. Absent in older reports. */
  aiUsage?: ModelUsage[];
  /** The investigation agent's notes (absent/null when it didn't run). */
  investigation?: {
    notes: InvestigationNoteData[];
    steps: AgentStep[];
    plans?: { wave: 1 | 2; by: "lead-agent" | "code"; reason?: string }[];
    agents?: SwarmAgentData[];
  } | null;
  /** Crawled pages with titles, for the chat agent's page search. */
  pageIndex?: { url: string; title: string | null }[];
}

export interface ModelUsage {
  provider: string;
  model: string;
  task: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  estCostUsd: number;
  ok: boolean;
}

export interface AgentStep {
  n: number;
  tool: string;
  ok: boolean;
  evidence: string;
}

export interface SwarmAgentData {
  wave: 1 | 2;
  skill: string;
  label: string;
  findingIds: string[];
  steps: AgentStep[];
  stopReason: string;
  notes: number;
  ms: number;
}

export interface InvestigationNoteData {
  findingId: string;
  note: string;
  steps: AgentStep[];
}

export interface ChatAction {
  type: "select" | "reverify";
  n: number;
}

export interface RenderSummary {
  url: string;
  available: boolean;
  lcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  pageWeightBytes: number | null;
  mobileOverflow: boolean;
  /** 390px JPEG data URL. */
  mobileScreenshot?: string;
}

/** One finding's presence on one page, as sent to /api/snapshot. */
export interface PageMark {
  n: number;
  selector?: string;
  severity: Severity;
  title: string;
}

/** Re-verify state for one finding (POST /api/reverify). */
export type VerifyState =
  | { state: "checking" }
  | { state: "error"; error: string }
  | {
      state: "done";
      outcome: "fixed" | "still-there" | "unverified";
      note: string;
      evidence?: FindingEvidence[];
      at: string;
    };

export interface SnapshotResponse {
  html: string;
  located: number[];
  pageLevel: number[];
}
