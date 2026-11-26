# Store Doctor

Paste in a Shopify store URL, get a ranked list of what's costing
that merchant money — each finding with the exact evidence. Approve
a fix and it re-checks to prove it's gone.

## One-sentence pitch

An agent that audits a Shopify store and fixes what it finds, with
proof — deterministic checkers do all the measuring so a finding
can't be invented, and the LLM only groups and explains.

## What it does (demo scope)

- **Two-tier crawl:** Tier 1 static fetch + cheerio parse (title,
  meta, headings, images, links, JSON-LD, scripts); Tier 2
  Playwright render of key pages (real LCP/CLS/TBT, mobile
  overflow, tap targets, console errors, screenshots). Degrades
  gracefully — no Chromium, no problem: Tier 1 facts only,
  labelled in the UI.
- **Ten deterministic checkers:** meta, images, links, content,
  schema, structure, performance, mobile, commerce, accessibility.
  Severity is computed by explicit rules in code; findings rank by
  impact (severity + page type + pages sharing the issue +
  homepage linkage), with a one-line reason per score.
- **Synthesizer:** one LLM call — groups duplicates (30 missing-alt
  pages → one finding), explains plainly, writes a 3-line summary.
  A mechanical number guard strips any number no checker measured.
  No key → raw-findings mode, labelled honestly.
- **Fixer:** diffs for the top 5 fixable findings (alt text, meta
  descriptions, description expansion, image compression) with
  approve buttons. Nothing applies without approval; no live Admin
  API writes in Thursday scope.
- **Re-verification:** after approval, the agent re-crawls the
  affected pages and confirms the finding is gone — or re-opens
  it. A fix that can't be verified is reported as unverified,
  never as done.
- **Politeness:** 50-page cap, 1 request per second, robots.txt
  respected, identifying User-Agent. Public storefront pages only
  — no login, no admin access, no customer data.

## Stack (default — swap for what you know)

Next.js (App Router) + TypeScript, deployed on Vercel. One LLM
provider key, server-side only, in env vars. Model: gpt-4o-mini
(~$0.01 per audit — 1 synthesis call + a few fix drafts).
Playwright + Chromium for Tier 2 (`npx playwright install
chromium`).

```
app/            audit page, /api/audit boundary
lib/            discover.ts (sitemap + robots), crawl.ts (Tier 1 +
                polite fetcher), render.ts (Tier 2 Playwright),
                report.ts (finding type + severity + ranking),
                synthesize.ts (group + explain + number guard),
                fixer.ts (fix diffs + expansion guard),
                reverify.ts (re-crawl + confirm/reopen),
                orchestrator.ts (audit loop + retry policy),
                model.ts (OpenAI call + backoff)
lib/checkers/   one pure-function file per checker (10)
tests/          fixtures (local fixture store server), checkers,
                report, synthesize, fixer, reverify, discover,
                orchestrator — 71 tests, all passing
```

## Quick start

```bash
npm install
npx playwright install chromium   # Tier 2 render; without it the audit runs Tier 1 only
cp .env.example .env.local        # add your OpenAI API key (server-side only)
npm run dev                       # http://localhost:3000
npm test
```

## Demo store (the thing the demo audits)

`demo-store/` generates **Larch & Co.**, a fictional static storefront
with Shopify-style URLs, a sitemap and robots.txt. It's clean except
for four planted issues: a broken link on `/products/wool-beanie`
(404, critical), no meta description plus a ~2 MB PNG hero on
`/products/canvas-tote`, and 30 product pages with images missing
alt text. `tests/demo-store.test.ts` runs the real audit against it
and fails if a planted issue is missed or anything unplanned appears.

```bash
npm run demo-store:serve          # build + serve on http://127.0.0.1:4321
```

It's deployed as its **own** Vercel project (Root Directory =
`demo-store`, config in `demo-store/vercel.json`), because the audit
API only accepts public hostnames, so a localhost store can't be
audited through the UI. A real Shopify dev store isn't used because
dev-store storefronts sit behind a password page, so a public crawler
only sees `/password`.

## Security / trust line

- API key server-side only — never in client code, never committed to git.
- URL validated (`lib/urlGuard.ts`, `lib/ipRanges.ts`): http(s) only, no credentials,
  public hostnames only — private, loopback, link-local and IPv6
  local addresses are rejected (SSRF guard). Rate-limited per IP:
  audit 10/min, preview snapshots 60/min.
- The audit reads public pages only. It never logs in, never touches
  admin, customer, or order data. It respects robots.txt and crawls
  at most 50 pages at 1 request per second.
- Findings can't be invented: checkers are pure functions over
  measured facts, and the synthesizer's numbers are mechanically
  checked against the findings input. A prompt can be talked into
  passing an invented issue; a token check cannot.
- The fixer cannot express a write: it produces diffs for approval.
  There is no `editStore` tool. Description expansion is guarded —
  a new number or proper noun is rejected before it reaches a diff.
- No store data in logs. Only checker findings reach the synthesizer,
  but findings quote store text (link text, headings), so that text is
  treated as untrusted: capped, labelled, and every output sentence is
  mechanically checked (see the threat model).
- Tests never touch a real live merchant store — local fixture server
  only (tests/fixtures.ts).
- See `SPEC.md` for the full checklist.

## Threat model (short version — this is the SPEC.md checkbox)

Assets: the LLM API key, the server's network position (it must never
become a proxy into private networks), the audited store's goodwill
(politeness), and the trustworthiness of the report.

- **Key leak** → the key lives only in server env vars (`OPENAI_API_KEY`,
  read in `lib/orchestrator.ts`), never in the client bundle (no
  `NEXT_PUBLIC_` vars; checked in `.next/static`); `.gitignore` ignores
  every `.env*` except the template. Secrets scan of the tree and full
  git history: clean (see the security pass below). There is no
  pre-commit hook — run the `secrets-scan` skill before pushing.
- **SSRF** (making our server request `169.254.169.254`, localhost or a
  private network) → every request — crawl, link checks, image sizes,
  previews, and the Tier 2 browser — goes through one policy: the
  audited store's origin or a public URL. Public = not in any IANA
  special-use range (`lib/ipRanges.ts`, CIDR math, IPv4 + IPv6 incl.
  IPv4-mapped/compatible and NAT64) and not an internal name
  (`localhost.`, `*.internal`, single-label…). Redirects are followed by
  hand and every hop re-checked (`safeFetch` in `lib/urlGuard.ts`). At
  each API boundary the store's name must also *resolve* only to public
  addresses (DNS rebinding).
- **Hostile store HTML in the preview** → `lib/snapshot.ts` strips
  scripts, frames, `on*` handlers, `javascript:` URLs, meta refresh,
  form actions and our own pin markers; injects a CSP (`script-src
  'none'`, `base-uri` pinned to the store); renders in
  `<iframe srcdoc sandbox="allow-same-origin">` with no `allow-scripts`.
- **Prompt injection via store text** (link text, headings, console
  errors reach the synthesizer as quoted evidence; page text reaches the
  fixer) → prompts mark quoted text as untrusted data and are capped
  (top 40 findings, 200 chars per string, `max_tokens`, 30 s timeout);
  every output sentence is mechanically checked: numbers must be
  checker-measured (numbers inside quoted store text don't count),
  and links, domains, emails, markup and spelled-out statistics are
  dropped. Fixer drafts get the same checks plus the
  no-new-facts guard; failures fall back to deterministic drafts.
- **Abuse / politeness** → per-IP rate limits (audit 10/min, preview
  60/min), one audit per store at a time, JSON-only same-site POSTs
  (CSRF), RFC 9309 robots.txt (wildcards, Allow, our own UA group,
  5xx = disallow all, `Disallow: /` ends the audit), 50-page cap,
  1 req/s, a 240-request budget and a 250 s deadline per audit (hitting
  either skips work with a warning — it never creates a finding), 5 MB
  page/sitemap caps, client disconnect stops the crawl.
- **Hallucinated findings** → checkers measure deterministically, every
  finding carries evidence, the synthesizer can't add explanations for
  findings that don't exist.
- **Tier 2 browser** (runs the store's JavaScript) → Chromium sandbox on
  (`PLAYWRIGHT_NO_SANDBOX=1` is an explicit opt-out), every request
  routed through the same URL policy, service workers and WebSockets
  blocked.
- **App hardening** → `frame-ancestors 'none'` + `X-Frame-Options`,
  `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, no
  `X-Powered-By`; errors are logged by class/code only (no store data).
- **Out of scope for the demo:** live Admin API writes, vision-model
  alt text, contrast checking, multi-user isolation, scheduled
  re-audits (all v2, see SPEC.md).

### Security pass — Nov 26, 2026

Reviewed with the OWASP `code-review-security`, `api-security-review`,
`secrets-scan`, `sca-audit` and `llm-risk-assess` skills. Every fix
landed test-first.

| # | Finding | Status | Test |
|---|---|---|---|
| 1 | Crawler followed redirects → SSRF | Fixed | `tests/safeFetch.test.ts` |
| 2 | Link checks / image HEADs could target private IPs | Fixed (same policy) | `tests/safeFetch.test.ts` |
| 3 | Hostname blocklist gaps (`localhost.`, `100.64/10`, NAT64, `.internal`…) | Fixed | `tests/urlGuard.test.ts` |
| 4 | DNS rebinding (name → private IP) | Fixed at API boundary | `tests/urlGuard.test.ts` |
| 5 | Unbounded bodies (pages, sitemaps, robots, previews) | Fixed | `tests/crawlLimits.test.ts`, `tests/robots.test.ts` |
| 6 | Many concurrent audits of one store | Fixed (per-host lock) | `tests/urlGuard.test.ts` |
| 7 | No request budget / deadline / cancel | Fixed | `tests/budget.test.ts` |
| 8 | robots.txt: `Disallow: /` ignored, no wildcards/Allow/UA group, 5xx = allow | Fixed | `tests/robots.test.ts` |
| 9 | CSRF on JSON APIs (text/plain form POST) | Fixed | `tests/urlGuard.test.ts` |
| 10 | Raw errors in logs | Fixed | `tests/urlGuard.test.ts` |
| 11 | Fixer meta draft steerable by page text | Fixed | `tests/fixer.test.ts` |
| 12 | Synthesizer: injected text, planted numbers, number words, prompt size | Fixed | `tests/synthesize.test.ts` |
| 13 | Number guard dropped every sentence ending in a number | Fixed (bug found on the way) | `tests/synthesize.test.ts` |
| 14 | Tier 2: `--no-sandbox`, unrestricted requests | Fixed | `tests/renderSecurity.test.ts` |
| 15 | Store could forge/hide preview pins (`data-sd`, `#sd-layer`) | Fixed | `tests/snapshot.test.ts` |
| 16 | No app security headers | Fixed | `tests/headers.test.ts` |
| 17 | Rate-limiter map never pruned | Fixed | `tests/urlGuard.test.ts` |

**Accepted risks (with reason):**
- *DNS can change between our check and the connection* (time-of-check
  gap). Closing it needs connect-time IP pinning (an undici `Agent` with
  a guarded `lookup`) — post-demo. Hostname and redirect checks still apply.
- *`/api/snapshot` fetches any public page*, not only audited ones:
  rate-limited, public-only, one request per call, sanitized. Binding
  it to audited origins needs signed tokens — post-demo.
- *Preview loads the store's images/CSS in the viewer's browser* (a
  tracking pixel sees the viewer's IP). It's the store being audited,
  referrer is off; a strict `img-src` would break most previews.
- *Description expansion can't catch lowercase invented claims*
  ("waterproof"): numbers, proper nouns, number words and links are
  caught; the draft is labelled and never applied without approval.
- *Rate limits and the per-store lock are per server instance*
  (in-memory). Fine for a demo; production wants a shared store or
  Vercel WAF rate limiting.
- *Dependencies:* `npm audit` 9 → 2. zod 3 → 4 and vitest 2 → 5 (with
  vite 8) upgraded. Remaining: `postcss` (high) via `next` (moderate) —
  build-time only, processes only our own CSS; the fix needs Next 16, a
  framework major not taken on demo day.

## Files

- `SPEC.md` — product spec: features, data model, acceptance criteria.
- `AGENT.md` — agent design: two-tier crawl, ten checkers, retry policy, eval set.
- `DESIGN.md` — design spec: audit app, tokens, states.
- `lib/discover.ts` — sitemap + homepage-link discovery, robots.txt.
- `lib/crawl.ts` — Tier 1 fetch + cheerio facts + polite fetcher.
- `lib/render.ts` — Tier 2 Playwright render + perf + screenshots.
- `lib/checkers/` — ten pure-function checkers with evidence.
- `lib/report.ts` — finding type, severity rules, impact ranking.
- `lib/synthesize.ts` — grouping + explanation + number guard.
- `lib/fixer.ts` — fix diffs + expansion guard.
- `lib/reverify.ts` — re-crawl fixed pages, confirm or re-open.
- `lib/orchestrator.ts` — the audit loop + retry policy.
- `tests/` — Vitest; `npm test` green (71 tests).
