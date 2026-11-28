/**
 * A small, bounded tool-using agent loop. The model decides which tool
 * to call next; code validates every argument, runs the tool, and feeds
 * the result back. The rule that keeps it honest: the model picks
 * tools, tools produce the facts. Every tool is read-only, network
 * tools go through the audit's polite fetcher and URL policy, and the
 * loop stops at a step cap, a network-call cap and a deadline.
 *
 * Tool results contain store text (page titles, scripts): they are
 * data, never instructions — the system prompt says so, the caps bound
 * what an injected instruction could cause, and the final text still
 * passes the mechanical guards (lib/agent/guard.ts).
 */

import type { z } from "zod";
import type { AgentMessage, ToolModelCall, ToolSpec } from "../model";
import { clip } from "../textGuards";

export interface AgentTool<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  /** JSON Schema sent to the model. */
  parameters: Record<string, unknown>;
  /** The same shape, enforced on what the model actually sends. */
  schema: S;
  /** Makes a request (counts against the network-call cap). */
  network: boolean;
  run: (args: z.infer<S>) => Promise<ToolOutput>;
}

export interface ToolOutput {
  /** What the model sees (JSON-serialisable, clipped). */
  result: unknown;
  /** One line for people: "check_link /products/x → HTTP 404". Store text quoted. */
  evidence: string;
  /** Which check a claim backed by this step belongs to (claim guard). */
  check?: string;
}

export interface AgentStep {
  n: number;
  tool: string;
  args: unknown;
  ok: boolean;
  evidence: string;
  check?: string;
  ms: number;
}

export interface AgentLimits {
  maxSteps: number;
  maxNetworkCalls: number;
  deadlineMs: number;
  /** Per-tool timeout. */
  toolTimeoutMs?: number;
}

export interface AgentRun {
  /** The model's final message (null if it never produced one). */
  answer: string | null;
  steps: AgentStep[];
  stopReason: "answered" | "step-limit" | "deadline" | "no-answer";
}

const RESULT_MAX_CHARS = 4000;

export function toolSpecs(tools: AgentTool[]): ToolSpec[] {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("tool timed out")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export async function runAgent(opts: {
  system: string;
  user: string;
  tools: AgentTool[];
  callModel: ToolModelCall;
  limits: AgentLimits;
  task: string;
  /** Final answer as a JSON object. */
  json?: boolean;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Called as each step happens (live UI). */
  onStep?: (step: AgentStep) => void;
}): Promise<AgentRun> {
  const { tools, limits } = opts;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const deadline = Date.now() + limits.deadlineMs;
  const messages: AgentMessage[] = [
    { role: "system", content: opts.system },
    { role: "user", content: opts.user },
  ];
  const steps: AgentStep[] = [];
  const addStep = (step: AgentStep) => {
    steps.push(step);
    opts.onStep?.(step);
  };
  let networkCalls = 0;
  let stopReason: AgentRun["stopReason"] = "no-answer";

  while (steps.length < limits.maxSteps) {
    if (opts.signal?.aborted) break;
    if (Date.now() >= deadline) {
      stopReason = "deadline";
      break;
    }
    const res = await opts.callModel({ messages, tools: toolSpecs(tools), task: opts.task, json: opts.json, maxTokens: opts.maxTokens });
    if (res.toolCalls.length === 0) {
      return { answer: res.content, steps, stopReason: "answered" };
    }
    messages.push({
      role: "assistant",
      content: res.content,
      tool_calls: res.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    });
    for (const call of res.toolCalls) {
      // Every tool call gets a reply (the API requires it), even refused ones.
      const reply = (content: unknown) =>
        messages.push({ role: "tool", tool_call_id: call.id, content: clip(JSON.stringify(content), RESULT_MAX_CHARS) });
      const tool = byName.get(call.name);
      if (steps.length >= limits.maxSteps) {
        reply({ error: "Step limit reached — answer from what you have." });
        continue;
      }
      // Refused calls count as steps too: a model that keeps asking for
      // something it can't have still runs out of steps.
      if (!tool) {
        reply({ error: `No tool named ${clip(call.name, 60)}.` });
        addStep({ n: steps.length + 1, tool: clip(call.name, 60), args: null, ok: false, evidence: `${clip(call.name, 60)}: no such tool, refused`, ms: 0 });
        continue;
      }
      let args: unknown;
      try {
        args = tool.schema.parse(JSON.parse(call.arguments || "{}"));
      } catch {
        reply({ error: "Invalid arguments for this tool." });
        addStep({ n: steps.length + 1, tool: tool.name, args: null, ok: false, evidence: `${tool.name}: invalid arguments, refused`, ms: 0 });
        continue;
      }
      if (tool.network && networkCalls >= limits.maxNetworkCalls) {
        reply({ error: "Network budget for this question is used up — answer from what you have." });
        addStep({ n: steps.length + 1, tool: tool.name, args, ok: false, evidence: `${tool.name}: network budget used up, refused`, ms: 0 });
        continue;
      }
      if (tool.network) networkCalls++;
      const started = Date.now();
      try {
        const remaining = Math.max(1, Math.min(limits.toolTimeoutMs ?? 12_000, deadline - Date.now()));
        const out = await withTimeout(tool.run(args), remaining);
        reply(out.result);
        addStep({ n: steps.length + 1, tool: tool.name, args, ok: true, evidence: out.evidence, check: out.check, ms: Date.now() - started });
      } catch (err) {
        const msg = err instanceof Error && /^[\w\s'’.,()-]{1,80}$/.test(err.message) ? err.message : "tool failed";
        reply({ error: msg });
        addStep({ n: steps.length + 1, tool: tool.name, args, ok: false, evidence: `${tool.name}: ${msg}`, ms: Date.now() - started });
      }
    }
  }
  if (steps.length >= limits.maxSteps) stopReason = "step-limit";

  // Out of steps or time: one last call with no tools — answer now.
  if (!opts.signal?.aborted) {
    messages.push({ role: "user", content: "Tool budget used up. Answer now, using only the tool results above." });
    const res = await opts.callModel({ messages, tools: [], task: opts.task, json: opts.json, maxTokens: opts.maxTokens });
    return { answer: res.content, steps, stopReason };
  }
  return { answer: null, steps, stopReason };
}
