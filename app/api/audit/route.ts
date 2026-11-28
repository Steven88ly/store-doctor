import { NextResponse } from "next/server";
import { runAudit } from "@/lib/orchestrator";
import { createAuditStream } from "@/lib/auditStream";
import {
  assertResolvesPublic,
  clientIp,
  makeHostLock,
  makeRateLimiter,
  parseStoreUrl,
  rejectCrossSite,
} from "@/lib/urlGuard";

/**
 * HTTP boundary: POST /api/audit (AGENT.md §2, §10). Accepts a store
 * URL as JSON { url }, runs the audit, and streams NDJSON: progress
 * lines while it works, then the ranked report (or an error line).
 * Validation failures return a plain JSON error before any streaming.
 *
 * Input validation: http(s) only, public hostnames only — private
 * and loopback addresses are rejected (SSRF guard: the audit must
 * never be usable to probe internal services). Rate limit: 10
 * audits per IP per minute (in-memory — fine for the demo; a real
 * deploy wants Redis). Audits are slow by design (polite crawl),
 * so the route allows up to 5 minutes.
 */

export const maxDuration = 300;

const rateLimited = makeRateLimiter(10, 60_000);
const storeLock = makeHostLock();

export async function POST(req: Request) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json(
      { error: "Too many requests — try again in a minute." },
      { status: 429 },
    );
  }

  // JSON only, same-site only (CSRF): a cross-site form can't drive audits.
  const crossSite = rejectCrossSite(req);
  if (crossSite) return NextResponse.json({ error: crossSite.error }, { status: crossSite.status });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body { url }." }, { status: 400 });
  }
  const parsedUrl = parseStoreUrl((body as { url?: unknown })?.url);
  if (!parsedUrl.ok) {
    return NextResponse.json({ error: parsedUrl.error }, { status: 400 });
  }
  const parsed = parsedUrl.url;

  // The name must not resolve to a private address (DNS rebinding).
  const resolved = await assertResolvesPublic(parsed.hostname);
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 400 });
  }

  // One audit per store at a time — politeness toward the merchant.
  const release = storeLock.acquire(parsed.hostname);
  if (!release) {
    return NextResponse.json(
      { error: "An audit of this store is already running — try again when it finishes." },
      { status: 409 },
    );
  }

  // Stream live progress, then the report, as NDJSON (lib/auditStream.ts).
  // req.signal fires when the client disconnects: the crawl stops then.
  // The per-store lock is held until the stream finishes, not just
  // until the response starts.
  const stream = createAuditStream(async (onProgress, onLive) => {
    try {
      return await runAudit(parsed.href, { signal: req.signal, onProgress, onLive });
    } finally {
      release();
    }
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
