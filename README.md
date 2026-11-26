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
- URL validated (`lib/urlGuard.ts`): http(s) only, no credentials,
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
- No store data in logs; nothing but checker findings reaches the model.
- Tests never touch a real live merchant store — local fixture server
  only (tests/fixtures.ts).
- See `SPEC.md` for the full checklist.

## Threat model (short version — this is the SPEC.md checkbox)

Assets: the LLM API key, the audited store's public data, the
generated report.
- **Key leak** (key in client bundle, git history, or logs) → keys live
  server-side only, in env vars; `.gitignore` covers `.env*`; a
  pre-commit secrets scan (OWASP `secrets-scan`) runs before every push.
- **SSRF via the URL input** (auditing `http://169.254.169.254/` or
  localhost to probe internal services) → the route rejects private,
  loopback, and link-local hostnames; only public http(s) URLs pass.
- **Abuse / cost** (someone spams the audit endpoint, or points it
  at a victim's store to hammer it) → rate limit per IP, 50-page cap,
  1 req/sec polite crawl, robots.txt respected, 10s per-page timeout.
- **Hostile store HTML in the preview** (the workspace shows each
  audited page; a store could ship script, event handlers or
  `javascript:` links aimed at the person running the audit) → three
  layers: `lib/snapshot.ts` strips scripts, frames, `on*` handlers,
  `javascript:` URLs, meta refresh and form actions; injects a CSP
  (`script-src 'none'`, `base-uri` pinned to the store's origin); and
  the page renders in `<iframe srcdoc sandbox="allow-same-origin">`
  with no `allow-scripts`, so a missed vector still can't execute.
  Evidence is located by comparing resolved URLs, never by building a
  CSS selector from input.
- **SSRF via redirects** → `/api/snapshot` follows redirects by hand
  (max 3) and re-runs the public-URL guard on every hop.
  *Known gaps (next security pass):* the guard checks hostnames, not
  resolved IPs (DNS rebinding), and the crawler's fetches still follow
  redirects automatically.
- **Hallucinated findings** (the core risk of the product — a false
  "your checkout is broken" destroys merchant trust) → three layers:
  checkers measure deterministically, every finding carries evidence,
  the synthesizer's numbers are mechanically guarded.
- **Prompt injection via store content** (a store page that tries to
  make the synthesizer emit instructions or links) → the model only
  ever sees checker findings, never raw HTML; the fixer output is
  validated (description expansion guard); rendered HTML is escaped.
- **Malicious store / huge crawl** (a store with 10,000 pages, or a
  page that never finishes loading) → 50-page cap, per-page timeout,
  unreachable pages become findings instead of killing the audit.
- **Out of scope for the demo:** live Admin API writes, vision-model
  alt text, contrast checking from rendered styles, multi-user
  isolation, scheduled re-audits (all v2, see SPEC.md).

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
