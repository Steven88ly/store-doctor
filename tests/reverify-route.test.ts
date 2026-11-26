/**
 * POST /api/reverify — the HTTP boundary for the closing loop. Same
 * guards as the other routes; findings arrive from the client, so
 * they're validated and capped before anything is fetched.
 */

import { describe, it, expect } from "vitest";
import { POST } from "../app/api/reverify/route";

const finding = {
  id: "f1",
  check: "links",
  title: "Broken link: HTTP 404",
  severity: "critical",
  evidence: [{ url: "https://shop.example/products/a", selector: 'a[href="https://shop.example/x"]', measured: "HTTP 404", tier: 1 }],
  affectedUrls: ["https://shop.example/products/a"],
};

const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  POST(new Request("https://app.example/api/reverify", { method: "POST", headers, body: JSON.stringify(body) }));

describe("POST /api/reverify", () => {
  it("rejects non-JSON (CSRF guard)", async () => {
    const res = await post({ storeUrl: "https://shop.example", findings: [finding] }, { "content-type": "text/plain" });
    expect(res.status).toBe(415);
  });

  it("rejects a private store URL", async () => {
    const res = await post({ storeUrl: "http://169.254.169.254", findings: [finding] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Only public store URLs can be audited.");
  });

  it.each([
    ["no findings", { storeUrl: "https://shop.example", findings: [] }],
    ["too many findings", { storeUrl: "https://shop.example", findings: Array(11).fill(finding) }],
    ["unknown check", { storeUrl: "https://shop.example", findings: [{ ...finding, check: "rm -rf" }] }],
    ["too many pages", { storeUrl: "https://shop.example", findings: [{ ...finding, affectedUrls: Array(6).fill("https://shop.example/p") }] }],
    ["not an object", "hello"],
  ])("rejects malformed input: %s", async (_what, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
  });
});
