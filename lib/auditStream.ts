/**
 * Turn an audit run into an NDJSON stream (one JSON object per line):
 *
 *   {"type":"progress","phase":"crawl","message":"…","done":3,"total":38}
 *   {"type":"page" | "findings" | "shot" | "plan" | "agent", …}   — the live view (lib/live.ts)
 *   …
 *   {"type":"report","report":{…}}      — or —
 *   {"type":"error","error":"…"}
 *
 * The polite crawl takes ~2 minutes; streaming progress means the
 * user sees what's happening instead of a spinner. Error messages
 * follow the same rule as the JSON route: an AuditError's message is
 * written for users; anything else is replaced with a generic one
 * (raw errors can carry store URLs or content).
 */

import { AuditError, type AuditProgress, type AuditReport } from "./orchestrator";
import type { LiveEvent } from "./live";
import { safeErrorLabel } from "./urlGuard";

export function createAuditStream(
  run: (onProgress: (p: AuditProgress) => void, onLive: (e: LiveEvent) => void) => Promise<AuditReport>,
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (obj: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(enc.encode(`${JSON.stringify(obj)}\n`));
        } catch {
          open = false; // client went away
        }
      };
      try {
        const report = await run((p) => send({ type: "progress", ...p }), (e) => send(e));
        send({ type: "report", report });
      } catch (err) {
        if (err instanceof AuditError) {
          send({ type: "error", error: err.message });
        } else {
          console.error("audit failed:", safeErrorLabel(err));
          send({ type: "error", error: "Audit failed — try again." });
        }
      } finally {
        if (open) controller.close();
      }
    },
  });
}
