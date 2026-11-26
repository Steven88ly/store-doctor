import { NextResponse } from "next/server";
import { runAudit, AuditError } from "@/lib/orchestrator";
import {
  assertResolvesPublic,
  clientIp,
  makeHostLock,
  makeRateLimiter,
  parseStoreUrl,
  rejectCrossSite,
  safeErrorLabel,
} from "@/lib/urlGuard";

/**
 * HTTP boundary: POST /api/audit (AGENT.md §2, §10). Accepts a store
 * URL as JSON { url }, runs the audit, returns the ranked report.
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

  try {
    // req.signal fires when the client disconnects: stop crawling then.
    const report = await runAudit(parsed.href, { signal: req.signal });
    return NextResponse.json(report);
  } catch (err) {
    if (err instanceof AuditError) {
      return NextResponse.json({ error: err.message }, { status: 422 });
    }
    // Class/code only: messages can carry store URLs or page content.
    console.error("audit failed:", safeErrorLabel(err));
    return NextResponse.json({ error: "Audit failed — try again." }, { status: 500 });
  } finally {
    release();
  }
}
