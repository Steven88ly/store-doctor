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
- **Polite by design.** robots.txt is respected (RFC 9309), the crawl
  runs at 1 request/second with a 50-page cap and a per-audit request
  budget, and it uses an identifying User-Agent. Public storefront
  pages only: no login, no admin, no customer data.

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
```

1. **Discover** pages from the sitemap (including Shopify-style
   sitemap indexes), falling back to homepage links. robots.txt rules
   apply to every request.
2. **Crawl (Tier 1)** each page politely and extract facts: title,
   meta, headings, images (with sizes), links (with statuses), JSON-LD,
   scripts and text.
3. **Render (Tier 2)** up to 8 key pages (homepage, top products,
   collections) in headless Chromium: LCP/CLS/TBT, page weight, layout
   and tap targets at 390px, JavaScript errors, and a phone screenshot
   attached to mobile findings as evidence. Runs on Vercel via
   serverless Chromium. If Chromium is unavailable the audit continues
   on Tier 1 facts and says so.
4. **Check and rank** with pure functions: same facts in, same findings
   out.
5. **Synthesize and draft fixes.** This is the only place an LLM is
   used, and its output is guarded (see [Security](#security)).
6. **Re-verify** on demand against the live store.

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

266 tests across checkers, ranking, synthesis guards, fixer guards,
re-verify, discovery/robots, the URL guard, sanitization, the API
routes, and the Tier 2 render (run against real Chromium when it's
installed; skipped otherwise). End-to-end tests run the real audit pipeline against a locally
served demo store and fail if a planted issue is missed or anything
unplanted appears. Tests never touch a live merchant store.

## Project structure

```
app/
  page.tsx               landing + workspace
  components/            Workspace, StorePreview, FindingCard
  api/audit/             run an audit
  api/snapshot/          sanitized page preview with evidence tagged
  api/reverify/          re-check findings on the live store
lib/
  discover.ts            sitemap + robots.txt (RFC 9309)
  crawl.ts               polite fetcher + Tier 1 page facts
  render.ts              Tier 2 headless render (sandboxed)
  checkers/              ten pure-function checkers
  report.ts              finding model, severity, impact ranking
  synthesize.ts          LLM grouping/explanations + number guard
  fixer.ts               fix diffs + no-new-facts guard
  reverify.ts            re-crawl and confirm / re-open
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
- Vision-model alt text
- Scheduled re-audits with a diff of what changed
- Cross-store data on which fixes actually move conversion
