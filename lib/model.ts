/**
 * Shared model-call contract (same as the resume app's
 * lib/agents/model.ts). Every LLM call is one model call with a
 * narrow system prompt. The call itself is injected so the
 * synthesizer and fixer are testable without a key and the
 * orchestrator owns the retry budget (AGENT.md §9).
 */

export interface ModelCallOptions {
  system: string;
  user: string;
  /** When true, request JSON mode and expect parseable JSON back. */
  json?: boolean;
  /** What the call is for ("synthesize", "fix:meta", "chat") — for telemetry. */
  task?: string;
  /** Output cap for this call (default MODEL_MAX_TOKENS). */
  maxTokens?: number;
  /** Earlier turns, between the system prompt and `user` (chat). */
  history?: { role: "user" | "assistant"; content: string }[];
}

/** One model call, as measured: who, what for, how long, how many tokens, roughly what it cost. */
export interface ModelUsage {
  provider: "openai";
  model: string;
  task: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  /** List-price estimate (MODEL_PRICES_USD_PER_1M) — not an invoice. */
  estCostUsd: number;
  ok: boolean;
}

/**
 * USD per 1M tokens, list prices as of Nov 2026. Used for an estimate
 * shown next to the report; unknown models cost 0 and say so.
 */
export const MODEL_PRICES_USD_PER_1M: Record<string, { input: number; output: number }> = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-4o": { input: 2.5, output: 10 },
};

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = MODEL_PRICES_USD_PER_1M[model];
  if (!price) return 0;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** A spend cap was reached: the call is never sent. Never retried. */
export class ModelBudgetError extends Error {
  constructor(message = "AI token budget reached.") {
    super(message);
    this.name = "ModelBudgetError";
  }
}

/**
 * Per-instance daily cap on tokens (env DAILY_TOKEN_CAP). Best-effort:
 * serverless instances don't share memory, so the real global cap is
 * the provider dashboard's spend limit — this stops one warm instance
 * from running away with it.
 */
export const DAILY_TOKEN_CAP = Number(process.env.DAILY_TOKEN_CAP ?? 2_000_000);
const daily = { day: "", tokens: 0 };
function today(): string {
  return new Date().toISOString().slice(0, 10);
}
export function dailyTokensUsed(): number {
  return daily.day === today() ? daily.tokens : 0;
}
export function recordDailyTokens(n: number): void {
  if (daily.day !== today()) {
    daily.day = today();
    daily.tokens = 0;
  }
  daily.tokens += n;
}
/** Test hook. */
export function resetDailyTokens(): void {
  daily.day = "";
  daily.tokens = 0;
}

/**
 * Per-audit token budget: refuses calls once `maxTokens` (input +
 * output) have been spent across the usage log.
 */
export function withTokenBudget<O, R>(
  call: (opts: O) => Promise<R>,
  usage: ModelUsage[],
  maxTokens: number,
): (opts: O) => Promise<R> {
  return (opts) => {
    const spent = usage.reduce((n, u) => n + u.inputTokens + u.outputTokens, 0);
    if (spent >= maxTokens) return Promise.reject(new ModelBudgetError("This audit's AI token budget is spent."));
    return call(opts);
  };
}

// ── Tool calling (the agent loop, lib/agent/loop.ts) ────────────────

/** A tool the model may call, described as JSON Schema for the API. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Raw JSON arguments, exactly as the model sent them (validated by the loop). */
  arguments: string;
}

export type AgentMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolModelOptions {
  messages: AgentMessage[];
  /** Empty = the model must answer now, no more tools. */
  tools: ToolSpec[];
  task?: string;
  maxTokens?: number;
  /** Ask for a JSON object as the final answer. */
  json?: boolean;
}

export interface ToolModelResult {
  content: string | null;
  toolCalls: ToolCall[];
}

export type ToolModelCall = (opts: ToolModelOptions) => Promise<ToolModelResult>;

/** OpenAI chat completions with function calling. Same caps, telemetry and errors as createOpenAICall. */
export function createOpenAIToolCall(
  apiKey: string,
  model = "gpt-4o-mini",
  onUsage?: (u: ModelUsage) => void,
  fetchFn: typeof fetch = fetch,
): ToolModelCall {
  return async ({ messages, tools, task = "agent", maxTokens, json }) => {
    if (dailyTokensUsed() >= DAILY_TOKEN_CAP) throw new ModelBudgetError("Daily AI token cap reached on this server.");
    const started = Date.now();
    const record = (ok: boolean, inputTokens = 0, outputTokens = 0) => {
      recordDailyTokens(inputTokens + outputTokens);
      onUsage?.({
        provider: "openai",
        model,
        task,
        latencyMs: Date.now() - started,
        inputTokens,
        outputTokens,
        estCostUsd: estimateCostUsd(model, inputTokens, outputTokens),
        ok,
      });
    };
    let res: Response;
    try {
      res = await fetchFn("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          messages,
          // Agents should be repeatable: same report, same investigation.
          temperature: 0,
          ...(tools.length > 0
            ? { tools: tools.map((t) => ({ type: "function", function: t })), parallel_tool_calls: false }
            : {}),
          ...(json ? { response_format: { type: "json_object" } } : {}),
          max_tokens: Math.min(maxTokens ?? MODEL_MAX_TOKENS, MODEL_MAX_TOKENS),
        }),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
    } catch (err) {
      record(false);
      throw err;
    }
    if (!res.ok) record(false);
    if (res.status === 401 || res.status === 403) throw new ModelAuthError();
    if (res.status === 429) {
      const retryAfter = res.headers.get("Retry-After");
      throw new ModelRateLimitError(retryAfter ? parseInt(retryAfter, 10) : undefined);
    }
    if (!res.ok) throw new Error(`LLM call failed: ${res.status}`);
    const data = (await res.json()) as {
      choices: { message: { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    record(true, data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0);
    const msg = data.choices[0].message;
    return {
      content: msg.content,
      toolCalls: (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
    };
  };
}

export type ModelCall = (opts: ModelCallOptions) => Promise<string>;

export class ModelAuthError extends Error {
  constructor() {
    super("LLM auth failed (401/403) — check OPENAI_API_KEY. Never retried.");
    this.name = "ModelAuthError";
  }
}

export class ModelRateLimitError extends Error {
  constructor(public retryAfterSeconds?: number) {
    super("LLM rate limited (429).");
    this.name = "ModelRateLimitError";
  }
}

/**
 * OpenAI chat-completions call. Server-side only — the key never
 * leaves the server. gpt-4o-mini by default (see .env.example).
 */
export const MODEL_MAX_TOKENS = 1500;
export const MODEL_TIMEOUT_MS = 30_000;

export function createOpenAICall(
  apiKey: string,
  model = "gpt-4o-mini",
  onUsage?: (u: ModelUsage) => void,
  fetchFn: typeof fetch = fetch,
): ModelCall {
  return async ({ system, user, json, task = "other", maxTokens, history = [] }) => {
    if (dailyTokensUsed() >= DAILY_TOKEN_CAP) throw new ModelBudgetError("Daily AI token cap reached on this server.");
    const started = Date.now();
    const record = (ok: boolean, inputTokens = 0, outputTokens = 0) => {
      recordDailyTokens(inputTokens + outputTokens);
      onUsage?.({
        provider: "openai",
        model,
        task,
        latencyMs: Date.now() - started,
        inputTokens,
        outputTokens,
        estCostUsd: estimateCostUsd(model, inputTokens, outputTokens),
        ok,
      });
    };
    let res: Response;
    try {
      res = await fetchFn("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: system }, ...history, { role: "user", content: user }],
        ...(json ? { response_format: { type: "json_object" } } : {}),
        // Bounded cost per call; the summary + explanations fit easily.
        max_tokens: Math.min(maxTokens ?? MODEL_MAX_TOKENS, MODEL_MAX_TOKENS),
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
    } catch (err) {
      record(false);
      throw err;
    }
    if (!res.ok) record(false);
    if (res.status === 401 || res.status === 403) throw new ModelAuthError();
    if (res.status === 429) {
      const retryAfter = res.headers.get("Retry-After");
      throw new ModelRateLimitError(
        retryAfter ? parseInt(retryAfter, 10) : undefined,
      );
    }
    if (!res.ok) throw new Error(`LLM call failed: ${res.status}`);
    const data = (await res.json()) as {
      choices: { message: { content: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    record(true, data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0);
    return data.choices[0].message.content;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Retry budget for a single model call (AGENT.md §9): transient
 * failures (timeout, 5xx) get exponential backoff, 3 attempts
 * (1s, 2s, 4s). Auth failures are never retried. Rate limits respect
 * Retry-After, else back off 3 attempts.
 */
export async function callModelWithBackoff(
  call: ModelCall,
  opts: ModelCallOptions,
): Promise<string> {
  let delay = 1000;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await call(opts);
    } catch (err) {
      if (err instanceof ModelAuthError || err instanceof ModelBudgetError) throw err;
      if (err instanceof ModelRateLimitError) {
        if (attempt === 2) throw err;
        await sleep((err.retryAfterSeconds ?? delay / 1000) * 1000);
        delay *= 2;
        continue;
      }
      if (attempt === 2) throw err;
      await sleep(delay);
      delay *= 2;
    }
  }
  throw new Error("unreachable");
}

/**
 * The server's model call from env (OPENAI_API_KEY, LLM_MODEL), with
 * retries; every call's usage is pushed onto `usage`. Null without a key
 * (raw-findings mode).
 */
export function makeModelCall(usage: ModelUsage[] = []): ModelCall | null {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const model = process.env.LLM_MODEL ?? "gpt-4o-mini";
  const raw = createOpenAICall(key, model, (u) => usage.push(u));
  return (opts) => callModelWithBackoff(raw, opts);
}

/** The server's tool-calling model from env, with retries and usage recorded. Null without a key. */
export function makeToolModelCall(usage: ModelUsage[] = []): ToolModelCall | null {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const raw = createOpenAIToolCall(key, process.env.LLM_MODEL ?? "gpt-4o-mini", (u) => usage.push(u));
  return async (opts) => {
    let delay = 1000;
    for (let attempt = 0; ; attempt++) {
      try {
        return await raw(opts);
      } catch (err) {
        if (err instanceof ModelAuthError || err instanceof ModelBudgetError || attempt === 2) throw err;
        const wait = err instanceof ModelRateLimitError ? (err.retryAfterSeconds ?? delay / 1000) * 1000 : delay;
        await new Promise((r) => setTimeout(r, wait));
        delay *= 2;
      }
    }
  };
}
