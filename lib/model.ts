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

export function createOpenAICall(apiKey: string, model = "gpt-4o-mini"): ModelCall {
  return async ({ system, user, json }) => {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        ...(json ? { response_format: { type: "json_object" } } : {}),
        // Bounded cost per call; the summary + explanations fit easily.
        max_tokens: MODEL_MAX_TOKENS,
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    });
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
    };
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
      if (err instanceof ModelAuthError) throw err;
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
