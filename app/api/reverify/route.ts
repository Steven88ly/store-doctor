import { NextResponse } from "next/server";
import { z } from "zod";
import { reverifyOnStore } from "@/lib/reverify";
import { makeFinding } from "@/lib/report";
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
 * POST /api/reverify { storeUrl, findings } → one outcome per finding:
 * "fixed" | "still-there" | "unverified" (lib/reverify.ts).
 *
 * The closing loop of the demo: the merchant changes their store,
 * Store Doctor re-crawls only the affected pages and proves it. Never
 * writes to the store. Findings come from the client, so they are
 * validated and capped here; every fetch goes through the same policy
 * as the audit, and findings about other origins are not re-checked.
 */

export const maxDuration = 60;

const rateLimited = makeRateLimiter(20, 60_000);
const storeLock = makeHostLock();

const CHECKS = [
  "meta", "images", "links", "content", "schema", "structure",
  "performance", "mobile", "commerce", "accessibility",
] as const;

const Body = z.object({
  storeUrl: z.string().max(2048),
  findings: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        check: z.enum(CHECKS),
        title: z.string().max(300),
        severity: z.enum(["critical", "major", "minor"]).optional(),
        evidence: z
          .array(
            z.object({
              url: z.string().max(2048),
              selector: z.string().max(1000).optional(),
              measured: z.string().max(500),
              tier: z.union([z.literal(1), z.literal(2)]),
            }),
          )
          .max(5),
        affectedUrls: z.array(z.string().max(2048)).min(1).max(5),
      }),
    )
    .min(1)
    .max(10),
});

export async function POST(req: Request) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "Too many requests — try again in a minute." }, { status: 429 });
  }
  const crossSite = rejectCrossSite(req);
  if (crossSite) return NextResponse.json({ error: crossSite.error }, { status: crossSite.status });

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Expected a JSON body { storeUrl, findings }." }, { status: 400 });
  }
  const parsed = parseStoreUrl(body.storeUrl);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const resolved = await assertResolvesPublic(parsed.url.hostname);
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });

  const release = storeLock.acquire(parsed.url.hostname);
  if (!release) {
    return NextResponse.json({ error: "A re-check of this store is already running." }, { status: 409 });
  }
  try {
    const findings = body.findings.map((f) => ({
      ...makeFinding({
        check: f.check,
        severity: f.severity ?? "minor",
        title: f.title,
        detail: "",
        evidence: f.evidence,
        affectedUrls: f.affectedUrls,
        pageType: "page",
        linkedFromHomepage: false,
      }),
      id: f.id,
    }));
    const results = await reverifyOnStore(findings, { storeUrl: parsed.url.href, signal: req.signal });
    return NextResponse.json({ results, checkedAt: new Date().toISOString() }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("reverify failed:", safeErrorLabel(err));
    return NextResponse.json({ error: "Re-check failed — try again." }, { status: 500 });
  } finally {
    release();
  }
}
