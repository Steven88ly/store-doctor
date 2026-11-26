import { NextResponse } from "next/server";
import { z } from "zod";
import { assertResolvesPublic, clientIp, makeRateLimiter, parseStoreUrl, rejectCrossSite } from "@/lib/urlGuard";
import { fetchSnapshotHtml, locateMarks, sanitizeSnapshot } from "@/lib/snapshot";

/**
 * POST /api/snapshot { url, marks } → a sanitized copy of one store
 * page with the evidence elements tagged, for the workspace preview.
 *
 * One request to the store per call, through the same public-URL
 * guard as the audit (every redirect hop re-checked). The client
 * caches per page, so browsing the preview doesn't re-hit the store.
 * Store HTML is never logged.
 */

const rateLimited = makeRateLimiter(60, 60_000);

const Body = z.object({
  url: z.string().max(2048),
  marks: z
    .array(z.object({ n: z.number().int().min(1).max(999), selector: z.string().max(1000).optional() }))
    .max(300),
});

export async function POST(req: Request) {
  if (rateLimited(clientIp(req))) {
    return NextResponse.json({ error: "Too many requests — try again in a minute." }, { status: 429 });
  }
  // JSON only, same-site only (CSRF): a cross-site form can't drive audits.
  const crossSite = rejectCrossSite(req);
  if (crossSite) return NextResponse.json({ error: crossSite.error }, { status: crossSite.status });

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Expected a JSON body { url, marks }." }, { status: 400 });
  }
  const parsed = parseStoreUrl(body.url);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const resolved = await assertResolvesPublic(parsed.url.hostname);
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: 400 });

  const fetched = await fetchSnapshotHtml(parsed.url.href);
  if (!fetched.ok) return NextResponse.json({ error: fetched.error }, { status: 502 });

  try {
    // Locate against the audited URL (the evidence was resolved against
    // it); the base href uses the final URL so assets load after redirects.
    const clean = sanitizeSnapshot(fetched.html, fetched.finalUrl);
    const result = locateMarks(clean, parsed.url.href, body.marks);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Preview unavailable for this page." }, { status: 422 });
  }
}
