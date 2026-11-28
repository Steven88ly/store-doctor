# Store Doctor

An audit agent for Shopify storefronts. Store Doctor crawls a store,
finds what's costing the merchant sales, and shows every finding
pinned on the actual page with the evidence that proves it. When the
merchant fixes something, it re-checks the live store to confirm the
fix worked.

**Live demo:** [store-doctor-roan.vercel.app](https://store-doctor-roan.vercel.app)
— try it on the demo store, [demo-store-psi-nine.vercel.app](https://demo-store-psi-nine.vercel.app)
(a fictional shop with planted issues).

## Features

- **Ranked findings with evidence.** Ten deterministic checkers (meta,
  images, links, content, structured data, structure, performance,
  mobile, commerce, accessibility). Every finding carries the page, the
  element and the measured value, e.g. `a[href=…] — HTTP 404`. Findings
  are ranked by impact: severity, page type, how many pages share the
  issue, and whether the page is linked from the homepage.
- **See it on the store.** A split view shows a sanitized copy of each
  page beside the report, with every issue outlined and numbered.
  Clicking a finding jumps to the element, and clicking a pin selects
  the finding.
- **Re-verify on the live store.** After the merchant changes their
  store, Store Doctor re-crawls only the affected pages and reports
  *fixed*, *still there* (with fresh evidence) or *couldn't verify*.
  An unverifiable fix is never reported as done.
- **Fix drafts, never writes.** Suggested alt text, meta descriptions,
  description expansions and image-compression estimates, shown as
  before/after diffs to approve. Store Doctor has no write access to
  the store.
- **AI that can't invent findings.** The checkers do all the
  measuring. The model only groups and explains, and its output is
  checked mechanically: a sentence is dropped if it cites a number no
  checker measured, contains a link or markup, or raises an issue no
  checker found (no "your checkout is broken" on a healthy store). Without an API key the app runs in a
  labelled raw-findings mode.
- **Watch it work.** No loading screen: the store is on the left as it's
  read (a safe, script-free preview, pins popping onto what's wrong),
  then what a phone shows in the real browser. On the right, issues
  appear the moment a checker finds them and the agents' tool calls
  scroll by. The live view is built from pages the crawl already
  downloaded, so it costs the store no extra requests.
- **Agent swarm.** A lead agent reads the ranked findings and assigns
  the ones worth investigating to five specialist agents (page health,
  broken links, SEO & content, speed & mobile, trust & accessibility).
  The specialists run in parallel, each with only its own read-only
  tools. For a broken link, the broken-link agent re-checks the link,
  searches the crawled pages and recommends the page it probably meant
  ("point it at Herringbone Wool Scarf, /products/wool-scarf"). Each
  note shows the tool calls it rests on, and the report shows the
  lead agent's plan and every specialist's steps.
- **Ask about the report.** A side chat agent answers questions ("is
  the scarf link still broken?") and can investigate before answering:
  read the report, check a link, read a store page, re-verify a card.
  It shows every step, can never change the store, and passes the
  same guards as the summary.
- **Speed and AI cost, measured.** Each report shows wall-clock time
  per phase and every model call with its latency, tokens and an
  estimated cost.
- **Any public store, politely.** Parallel workers with per-host
  limits: up to 3 requests in flight to the store (~3 req/s), one at a
  time to any other host, robots.txt (RFC 9309) and its Crawl-delay
  respected, and back-off on HTTP 429. Bot walls, password pages and
  rate limits end in an honest message, never in findings. A 50-page
  cap sampled across page types, a per-audit request budget, and an
  identifying User-Agent. Public storefront pages only: no login, no
  admin, no customer data.

## How it works

```mermaid
flowchart LR
    A[Store URL] --> B[Discover<br/>sitemap + robots.txt]
    B --> C[Tier 1 crawl<br/>static HTML facts]
    C --> D[Tier 2 render<br/>headless Chromium]
    C --> E[10 checkers<br/>deterministic findings + evidence]
    D --> E
    E --> F[Rank by impact]
    F --> G[Synthesize<br/>LLM groups + explains, number guard]
    F --> H[Fix drafts<br/>diffs for approval]
    G --> I[Report + store preview]
    H --> I
    I -- merchant fixes store --> J[Re-verify<br/>re-crawl affected pages]
    I --> K[Side chat<br/>answers from the report, guarded]
    K -. suggests .-> J
```

1. **Discover** pages from the sitemap (including Shopify-style
   sitemap indexes), falling back to homepage links. robots.txt rules
   apply to every request.
2. **Crawl (Tier 1)** pages with parallel workers and extract facts:
   title, meta, headings, images (with sizes), links (with statuses),
   JSON-LD, scripts and text. Links to pages already crawled reuse
   their status instead of being requested again.
3. **Render (Tier 2)** up to 8 key pages (homepage, top products,
   collections) in headless Chromium: LCP/CLS/TBT, page weight, layout
   and tap targets at 390px, JavaScript errors, and a phone screenshot
   attached to mobile findings as evidence. Runs on Vercel via
   serverless Chromium. If Chromium is unavailable the audit continues
   on Tier 1 facts and says so. The render runs at the same time as
   the link checks.
4. **Check and rank** with pure functions: same facts in, same findings
   out.
5. **Synthesize and draft fixes.** This is the only place an LLM is
   used, and its output is guarded (see [Security](#security)).
6. **Re-verify** on demand against the live store.
7. **Chat** about the finished report (optional, needs the API key).

### Architecture notes

- **Code measures, agents investigate.** The crawl is bound by how fast
  it may politely talk to the store, not by reasoning, so it uses plain
  parallel workers behind a per-host scheduler (`PoliteFetcher` in
  `lib/crawl.ts`). Agents are used where judgment helps: choosing what
  to look into next. Each specialist is a *skill* (`lib/agent/skills.ts`:
  the findings it owns, its method, its tools, its caps). The lead agent's
  plan is validated in code (real skills, real findings, caps) and falls
  back to code routing if it fails (`lib/agent/swarm.ts`). Wave 1 starts
  on the Tier 1 findings while the browser is still rendering. Wave 2
  takes the findings only the render produced, in parallel with the
  summary and fix drafts, so the swarm adds little wall-clock time.
  Every agent runs a bounded tool loop (`lib/agent/loop.ts`):
  the model picks a tool, code validates the arguments and runs it, and
  the result goes back. The rule is that the model picks tools and the
  tools produce the facts. All tools are read-only and go through the
  same fetcher, URL policy and request budget. Limits: 6 steps / 4
  requests / 20 s per specialist, at most 6 findings per wave, 5 steps / 3 requests / 20 s per chat
  question. Temperature is 0, so a report investigates the same way twice.
- **Agent text is checked like everything else.** A number must come
  from a checker or a tool result. An issue topic must be backed by a
  finding or a tool step. A note may cite only steps about its own
  finding's page or link. "It's fixed" needs proof: a re-verify that
  came back fixed, or a live check of the broken link's own target.
- **Politeness is per host.** The store gets a few requests in flight
  with spaced starts; every other host (external links, CDNs) gets one
  at a time, several hosts in parallel. A 429 pauses for its
  Retry-After, halves the store's concurrency and retries once; a
  second one stops the crawl. A hard request budget holds even with
  parallel workers.
- **Overlap where it's free.** Link checks (mostly other hosts) and the
  Tier 2 render (one browser, like one shopper) run at the same time,
  and links to crawled pages reuse the crawl's status.
- **Guarded AI.** Summary, explanations, fix drafts and chat answers
  all pass mechanical checks: numbers must be measured, issue topics
  must be backed by a finding, no links or markup. Spend is capped per
  answer, per audit (40k tokens) and per server instance per day.

## Tech stack

- [Next.js 15](https://nextjs.org) (App Router) + TypeScript, deployed on [Vercel](https://vercel.com)
- [cheerio](https://cheerio.js.org) for HTML parsing; [Playwright](https://playwright.dev) + [@sparticuz/chromium](https://github.com/Sparticuz/chromium) for the Tier 2 render
- [zod](https://zod.dev) for request validation
- OpenAI `gpt-4o-mini` for synthesis (about $0.01 per audit), server-side only
- [Vitest](https://vitest.dev) for tests

## Getting started

Requires Node.js 22+.

```bash
git clone https://github.com/Steven88ly/store-doctor.git
cd store-doctor
npm install
cp .env.example .env.local     # optional: add OPENAI_API_KEY for AI synthesis
npm run dev                    # http://localhost:3000
```

Optional Tier 2 render (performance and mobile checks):

```bash
npx playwright install chromium
```

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `OPENAI_API_KEY` | No | Enables AI synthesis and model-written fix drafts. Without it, the app runs in raw-findings mode. Server-side only. |
| `LLM_MODEL` | No | Defaults to `gpt-4o-mini`. |
| `DAILY_TOKEN_CAP` | No | Per-instance daily cap on model tokens (default 2,000,000). Best-effort; set a spend limit in the OpenAI dashboard too. |
| `PLAYWRIGHT_NO_SANDBOX` | On Vercel | Set to `1` to allow Tier 2 on Vercel, which can't run Chromium's sandbox (see [SECURITY.md](SECURITY.md)). Leave unset elsewhere. |

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server |
| `npm run build` / `npm start` | Production build / serve |
| `npm test` | Run the test suite |
| `npm run demo-store:serve` | Build and serve the demo store at `http://127.0.0.1:4321` |

## Demo store

`demo-store/` generates **Larch & Co.**, a fictional storefront with
Shopify-style URLs, a sitemap and robots.txt. It's clean except for
planted issues: a broken link on a product page, a product with no
meta description and a 2 MB hero image, and 30 product pages with
images missing alt text. Two more need a real browser to find: a
broken reviews-app script that throws a JavaScript error, and a promo
banner that overflows a phone screen. `DEMO_STORE_FIXED=1` builds a variant with
the broken link corrected, which is used to demonstrate re-verify.

The demo store deploys as its own Vercel project (`demo-store/vercel.json`),
because the audit API only accepts public URLs.

## Testing

```bash
npm test
```

376 tests across the live view (sanitized previews, no extra requests), the agents (swarm planning and parallelism, tool loop limits, read-only tools, citation and "it's fixed" guards), checkers, ranking, synthesis guards, fixer guards,
re-verify, discovery/robots, the per-host scheduler (concurrency,
Crawl-delay, 429 back-off, budget), bot walls and password pages, the
chat guards, model telemetry and spend caps, the URL guard,
sanitization, the API routes, and the Tier 2 render (run against real Chromium when it's
installed; skipped otherwise). End-to-end tests run the real audit pipeline against a locally
served demo store and fail if a planted issue is missed or anything
unplanted appears. Tests never touch a live merchant store.

## Project structure

```
app/
  page.tsx               landing + workspace
  components/            Workspace, StorePreview, FindingCard, GroupCard, ChatPanel, AiUsagePanel
  api/audit/             run an audit
  api/snapshot/          sanitized page preview with evidence tagged
  api/reverify/          re-check findings on the live store
  api/chat/              answer questions about a report (guarded)
lib/
  discover.ts            sitemap + robots.txt (RFC 9309)
  crawl.ts               per-host parallel fetcher + Tier 1 page facts
  render.ts              Tier 2 headless render (sandboxed)
  checkers/              ten pure-function checkers
  report.ts              finding model, severity, impact ranking
  synthesize.ts          LLM grouping/explanations + number guard
  fixer.ts               fix diffs + no-new-facts guard
  reverify.ts            re-crawl and confirm / re-open
  chat.ts                chat answers (agent + fallback) + guards
  agent/                 tool loop, read-only tools, evidence guard, skills, lead agent + swarm
  model.ts               model calls, telemetry, spend caps
  orchestrator.ts        the audit loop, budget and deadline
  urlGuard.ts, ipRanges.ts   SSRF guard, rate limits, CSRF check
  snapshot.ts            HTML sanitizer for the preview
demo-store/              demo storefront generator + local server
tests/                   Vitest suites and fixtures
```

Design docs: [`AGENT.md`](AGENT.md) (agent design and eval set),
[`SPEC.md`](SPEC.md) (product spec and data model) and
[`DESIGN.md`](DESIGN.md) (UI design).

## Security

Store Doctor fetches URLs that users supply and renders third-party
HTML, so it's built defensively:

- **SSRF protection.** Every outbound request (crawl, link checks,
  previews, headless browser) passes one URL policy. Private and
  special-use IP ranges are blocked by CIDR checks, redirects are
  re-checked hop by hop, and the store's hostname must resolve to
  public addresses.
- **Untrusted HTML.** Previews are sanitized, carry a no-script CSP,
  and render in a sandboxed iframe without script execution.
- **Prompt-injection defence.** Store text reaches the model only as
  capped, labelled data, and model output is mechanically validated
  before anyone sees it.
- **API hardening.** Rate limits, one audit per store at a time,
  JSON-only same-site requests, security headers, the API key
  server-side only, and no store data in logs.

The full threat model, the security review and accepted risks are in
[`SECURITY.md`](SECURITY.md).

## Roadmap

- Shopify Admin API write-back: apply approved fixes, then re-verify
- A separate render worker for Tier 2 (sandboxed, with no access to the app's secrets)
- Multi-model routing (OpenAI + Claude) with fallback, and vision-model alt text
- Scheduled re-audits with a diff of what changed
- Cross-store data on which fixes actually move conversion
