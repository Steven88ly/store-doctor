/**
 * Side chat (sprint): answers come from the report only, through the
 * same mechanical guards as the synthesizer. Stubbed model — no key,
 * no network. The route test covers the HTTP boundary.
 */

import { describe, it, expect, afterEach } from "vitest";
import { answerChat, guardAnswer, NOT_IN_REPORT, type ChatCard } from "../lib/chat";
import { makeFinding } from "../lib/report";
import { POST } from "../app/api/chat/route";

const broken = makeFinding({
  check: "links",
  severity: "critical",
  title: "Broken link: HTTP 404",
  detail: '"Merino Scarf" points to a page that does not load.',
  evidence: [{ url: "https://shop.example/products/wool-beanie", measured: "HTTP 404", tier: 1 }],
  affectedUrls: ["https://shop.example/products/wool-beanie"],
  pageType: "product",
  linkedFromHomepage: false,
});
const alt = makeFinding({
  check: "accessibility",
  severity: "minor",
  title: "1 image missing alt text",
  detail: "Screen readers can't describe this image.",
  evidence: [{ url: "https://shop.example/products/a", measured: "1 image without alt", tier: 1 }],
  affectedUrls: ["https://shop.example/products/a"],
  pageType: "product",
  linkedFromHomepage: false,
});
const cards: ChatCard[] = [
  { n: 1, finding: broken, pages: 1 },
  { n: 2, finding: alt, pages: 30 },
];
const stub = (out: unknown) => async () => (typeof out === "string" ? out : JSON.stringify(out));

describe("guardAnswer", () => {
  it("keeps sentences citing real cards and measured numbers", () => {
    const { cleaned, dropped } = guardAnswer("Fix card 1 first: the link returns HTTP 404. Then card 2.", cards);
    expect(cleaned).toBe("Fix card 1 first: the link returns HTTP 404. Then card 2.");
    expect(dropped).toEqual([]);
  });

  it("drops invented numbers and references to cards that don't exist", () => {
    const { cleaned, dropped } = guardAnswer("Card 1 matters. It costs you 47% of visitors. See card 9.", cards);
    expect(cleaned).toBe("Card 1 matters.");
    expect(dropped).toHaveLength(2);
  });

  it("drops claims about issues no finding supports", () => {
    const { cleaned } = guardAnswer("Your checkout is broken. Card 1 is the priority.", cards);
    expect(cleaned).toBe("Card 1 is the priority.");
  });
});

describe("answerChat", () => {
  it("returns the guarded answer and only valid, de-duplicated actions", async () => {
    const r = await answerChat("what first?", [], cards, stub({
      answer: "Start with card 1.",
      actions: [{ type: "select", n: 1 }, { type: "select", n: 1 }, { type: "reverify", n: 7 }, { type: "delete", n: 2 }],
    }));
    expect(r.answer).toBe("Start with card 1.");
    expect(r.actions).toEqual([{ type: "select", n: 1 }]);
  });

  it("an answer the guards empty out becomes the honest fallback, never a guess", async () => {
    const r = await answerChat("is my checkout broken?", [], cards, stub({ answer: "Yes, checkout fails on 3 pages.", actions: [] }));
    expect(r.answer).toBe(NOT_IN_REPORT);
    expect(r.stripped).toHaveLength(1);
  });

  it("unparseable model output is the fallback too", async () => {
    const r = await answerChat("hi", [], cards, stub("not json"));
    expect(r.answer).toBe(NOT_IN_REPORT);
  });

  it("sends history and cards, never more than the caps", async () => {
    let seen: { history?: unknown[]; user: string; maxTokens?: number } | null = null;
    const history = Array.from({ length: 20 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `t${i}` }));
    await answerChat("q", history, cards, async (opts) => {
      seen = opts;
      return JSON.stringify({ answer: "Card 2.", actions: [] });
    });
    expect(seen!.history).toHaveLength(6);
    expect(seen!.maxTokens).toBe(400);
    expect(JSON.parse(seen!.user).cards).toHaveLength(2);
  });
});

describe("POST /api/chat", () => {
  const body = { storeUrl: "https://shop.example", question: "What should I fix first?", history: [], cards: cards.map((c) => ({ ...c, finding: { ...c.finding } })) };
  const post = (b: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    POST(new Request("https://app.example/api/chat", { method: "POST", headers, body: JSON.stringify(b) }));
  const key = process.env.OPENAI_API_KEY;
  afterEach(() => {
    if (key === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = key;
  });

  it("rejects non-JSON (CSRF guard)", async () => {
    expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
  });

  it("rejects cross-site requests", async () => {
    const res = await post(body, { "content-type": "application/json", "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(403);
  });

  it.each([
    ["empty question", { ...body, question: "  " }],
    ["question too long", { ...body, question: "x".repeat(501) }],
    ["no cards", { ...body, cards: [] }],
    ["unknown check", { ...body, cards: [{ ...body.cards[0], finding: { ...body.cards[0].finding, check: "rm -rf" } }] }],
    ["no store URL", { ...body, storeUrl: undefined }],
    ["not an object", "hello"],
  ])("rejects malformed input: %s", async (_what, b) => {
    expect((await post(b)).status).toBe(400);
  });

  it("refuses a private store URL before any tool could fetch it", async () => {
    process.env.OPENAI_API_KEY = "test-key-not-used";
    const res = await post({ ...body, storeUrl: "http://169.254.169.254" });
    expect(res.status).toBe(400);
  });

  it("says so when no AI key is configured (503), instead of pretending", async () => {
    delete process.env.OPENAI_API_KEY;
    const res = await post(body);
    expect(res.status).toBe(503);
  });
});

describe("a cut direct answer", () => {
  it("if the first sentence is cut, leftover asides don't stand in for the answer", async () => {
    const { answerChat: ask } = await import("../lib/chat");
    const r = await ask("is my checkout broken?", [], cards, stub({
      answer: "Your checkout is broken. Additionally, card 1 is a broken link.",
      actions: [{ type: "select", n: 1 }],
    }));
    expect(r.answer).toBe(NOT_IN_REPORT);
    expect(r.actions).toEqual([]);
  });
});
