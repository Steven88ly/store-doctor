/**
 * Model telemetry + spend caps (sprint). Every model call records
 * latency, tokens and a cost estimate; a per-audit token budget and a
 * per-instance daily cap refuse calls before they're sent. Fake fetch —
 * no real API key, no network.
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  callModelWithBackoff,
  createOpenAICall,
  DAILY_TOKEN_CAP,
  estimateCostUsd,
  ModelBudgetError,
  recordDailyTokens,
  resetDailyTokens,
  withTokenBudget,
  type ModelUsage,
} from "../lib/model";

const completion = (content: string, prompt = 1000, out = 200) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: prompt, completion_tokens: out } }), {
    headers: { "content-type": "application/json" },
  });

beforeEach(() => resetDailyTokens());

describe("usage telemetry", () => {
  it("records provider, model, task, tokens, latency and cost for each call", async () => {
    const usage: ModelUsage[] = [];
    const sent: unknown[] = [];
    const fake: typeof fetch = async (_u, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return completion("{}", 1000, 200);
    };
    const call = createOpenAICall("test-key", "gpt-4o-mini", (u) => usage.push(u), fake);
    await call({ system: "s", user: "u", task: "synthesize" });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ provider: "openai", model: "gpt-4o-mini", task: "synthesize", inputTokens: 1000, outputTokens: 200, ok: true });
    expect(usage[0].latencyMs).toBeGreaterThanOrEqual(0);
    expect(usage[0].estCostUsd).toBeCloseTo((1000 * 0.15 + 200 * 0.6) / 1e6, 10);
  });

  it("records failed calls too (ok: false, no tokens)", async () => {
    const usage: ModelUsage[] = [];
    const call = createOpenAICall("k", "gpt-4o-mini", (u) => usage.push(u), async () => new Response("", { status: 500 }));
    await expect(call({ system: "s", user: "u" })).rejects.toThrow();
    expect(usage).toMatchObject([{ ok: false, inputTokens: 0, outputTokens: 0 }]);
  });

  it("sends chat history between the system prompt and the question", async () => {
    let body: { messages: { role: string }[]; max_tokens: number } | null = null;
    const call = createOpenAICall("k", "gpt-4o-mini", undefined, async (_u, init) => {
      body = JSON.parse(String(init?.body));
      return completion("ok");
    });
    await call({ system: "s", user: "q2", maxTokens: 400, history: [{ role: "user", content: "q1" }, { role: "assistant", content: "a1" }] });
    expect(body!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(body!.max_tokens).toBe(400);
  });

  it("unknown models are priced at 0 (an estimate, not a guess)", () => {
    expect(estimateCostUsd("some-new-model", 1e6, 1e6)).toBe(0);
  });
});

describe("spend caps", () => {
  it("the per-audit budget refuses calls once spent, without sending them", async () => {
    const usage: ModelUsage[] = [];
    let sent = 0;
    const raw = createOpenAICall("k", "gpt-4o-mini", (u) => usage.push(u), async () => {
      sent++;
      return completion("{}", 900, 200);
    });
    const call = withTokenBudget(raw, usage, 1000);
    await call({ system: "s", user: "u" });
    await expect(call({ system: "s", user: "u" })).rejects.toBeInstanceOf(ModelBudgetError);
    expect(sent).toBe(1);
  });

  it("the daily cap refuses calls, and budget errors are never retried", async () => {
    recordDailyTokens(DAILY_TOKEN_CAP);
    let sent = 0;
    const raw = createOpenAICall("k", "gpt-4o-mini", undefined, async () => {
      sent++;
      return completion("{}");
    });
    const started = Date.now();
    await expect(callModelWithBackoff(raw, { system: "s", user: "u" })).rejects.toBeInstanceOf(ModelBudgetError);
    expect(sent).toBe(0);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
