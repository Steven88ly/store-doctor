import { NextResponse } from "next/server";
import { z } from "zod";
import { answerChat, answerChatWithTools, CHAT_MAX_HISTORY, CHAT_MAX_QUESTION, type ChatCard } from "@/lib/chat";
import { makeModelCall, makeToolModelCall, ModelBudgetError, type ModelUsage } from "@/lib/model";
import { makeFinding } from "@/lib/report";
import { PoliteFetcher } from "@/lib/crawl";
import { makeTools } from "@/lib/agent/tools";
import { reverifyOnStore } from "@/lib/reverify";
import {
  assertResolvesPublic,
  clientIp,
  crawlPolicy,
  makeHostLock,
  makeRateLimiter,
  parseStoreUrl,
  rejectCrossSite,
  safeErrorLabel,
} from "@/lib/urlGuard";

/**
 * POST /api/chat { storeUrl, question, history, cards, pageIndex }
 *   → { answer, actions, steps, usage }.
 *
 * Answers questions about a finished report. The model may investigate
 * with read-only tools (lib/agent/tools.ts): read the report, search the
 * crawled pages, read a store page, check a link, follow redirects,
 * re-verify a card. Every request goes through the polite fetcher and
 * URL policy, at most 12 requests per question, one question per
 * store at a time. No server-side state: the client sends the cards
 * (validated and capped here). Every answer passes the number + claim
 * guards, with tool results counted as evidence. Spend is bounded per
 * answer, per IP (rate limit) and per instance (daily token cap).
 */

export const maxDuration = 60;

const rateLimited = makeRateLimiter(10, 60_000);
const storeLock = makeHostLock();
/** Requests one question may send (every redirect hop counts). */
const CHAT_FETCH_BUDGET = 12;

const CHECKS = [
  "meta", "images", "links", "content", "schema", "structure",
  "performance", "mobile", "commerce", "accessibility",
] as const;

const Body = z.object({
  storeUrl: z.string().max(2048),
  pageIndex: z
    .array(z.object({ url: z.string().max(2048), title: z.string().max(200).nullable() }))
    .max(60)
    .default([]),
  question: z.string().trim().min(1).max(CHAT_MAX_QUESTION),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(2000) }))
    .max(CHAT_MAX_HISTORY * 2)
    .default([]),
  cards: z
    .array(
      z.object({
        n: z.number().int().min(1).max(200),
        pages: z.number().int().min(1).max(500),
        finding: z.object({
          id: z.string().min(1).max(100),
          check: z.enum(CHECKS),
          severity: z.enum(["critical", "major", "minor"]),
          title: z.string().max(300),
          detail: z.string().max(1000),
          evidence: z
            .array(
              z.object({
                url: z.string().max(2048),
                selector: z.string().max(1000).optional(),
                measured: z.string().max(500),
                tier: z.union([z.literal(1), z.literal(2)]),
              }),
            )
            .max(3),
          affectedUrls: z.array(z.string().max(2048)).max(5),
        }),
      }),
    )
    .min(1)
    .max(40),
});

export async function POST(req: Request) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "Too many questions — try again in a minute." }, { status: 429 });
  }
  const crossSite = rejectCrossSite(req);
  if (crossSite) return NextResponse.json({ error: crossSite.error }, { status: crossSite.status });

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Expected a JSON body { question, history, cards }." }, { status: 400 });
  }

  const parsedUrl = parseStoreUrl(body.storeUrl);
  if (!parsedUrl.ok) return NextResponse.json({ error: parsedUrl.error }, { status: 400 });
  const usage: ModelUsage[] = [];
  const callModel = makeModelCall(usage);
  const callToolModel = makeToolModelCall(usage);
  if (!callModel || !callToolModel) {
    return NextResponse.json({ error: "Chat needs the AI key, which isn't configured on this server." }, { status: 503 });
  }

  const cards: ChatCard[] = body.cards.map((c) => ({
    n: c.n,
    pages: c.pages,
    finding: {
      ...makeFinding({
        check: c.finding.check,
        severity: c.finding.severity,
        title: c.finding.title,
        detail: c.finding.detail,
        evidence: c.finding.evidence,
        affectedUrls: c.finding.affectedUrls,
        pageType: "page",
        linkedFromHomepage: false,
      }),
      id: c.finding.id,
    },
  }));

  const resolved = await assertResolvesPublic(parsedUrl.url.hostname);
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });
  const release = storeLock.acquire(parsedUrl.url.hostname);
  if (!release) return NextResponse.json({ error: "Still answering your last question about this store." }, { status: 409 });

  try {
    const origin = parsedUrl.url.origin;
    const fetcher = new PoliteFetcher(fetch, 1000, undefined, crawlPolicy(origin), req.signal);
    fetcher.budget = CHAT_FETCH_BUDGET;
    const storeCards = cards.map((c) => ({ ...c, finding: c.finding }));
    const tools = makeTools(
      {
        storeOrigin: origin,
        fetcher,
        cards: storeCards,
        pageIndex: body.pageIndex.filter((p) => p.url.startsWith(origin)),
        reverify: async (n) => {
          const card = storeCards.find((c) => c.n === n)!;
          const [r] = await reverifyOnStore([card.finding], { storeUrl: origin, signal: req.signal });
          return { outcome: r?.outcome ?? "unverified", note: r?.note ?? "" };
        },
      },
      { reverify: true },
    );
    let result;
    try {
      result = await answerChatWithTools(body.question, body.history, cards, tools, callToolModel, req.signal);
    } catch (err) {
      if (err instanceof ModelBudgetError) throw err;
      // The tool loop failed: answer from the report alone rather than not at all.
      console.error("chat agent failed:", safeErrorLabel(err));
      result = await answerChat(body.question, body.history, cards, callModel);
    }
    return NextResponse.json({ ...result, usage }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof ModelBudgetError) {
      return NextResponse.json({ error: "The AI budget for today is used up — the report itself still works." }, { status: 429 });
    }
    console.error("chat failed:", safeErrorLabel(err));
    return NextResponse.json({ error: "Couldn't answer just now — try again." }, { status: 502 });
  } finally {
    release();
  }
}
