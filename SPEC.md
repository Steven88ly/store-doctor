# Store Doctor — Spec

> The MVP spec. The app must be demoable on its own in 60 seconds.

## Problem

A Shopify merchant's store leaks sales in ways nobody notices: a
broken link on a bestseller, a 2 MB hero image, a product page with
no description, missing alt text, no shipping info. The merchant
doesn't know, because nothing tells them — and the tools that do
tell them stop at a report nobody acts on.

## Users

One demo user: Steven, auditing a store he controls (a dev store
with planted issues, or Shopify's demo store). The audit reads
public storefront pages only — no login, no admin access, no
customer data. Never demo against a random merchant's live store.

## Features (MVP — Thursday night cutoff, nothing beyond this list)

### 1. URL in, ranked report out
- Paste a store URL. Discovery via sitemap first, homepage links
  as the fallback. Page cap 50, 1 request per second, robots.txt
  respected, identifying User-Agent.
- Two crawl tiers: Tier 1 static fetch + cheerio parse (title,
  meta, headings, images, links, JSON-LD, scripts); Tier 2
  Playwright render of key pages (real LCP/CLS/TBT, mobile
  overflow, tap targets, console errors, screenshots).
- Ten deterministic checkers (AGENT.md §3): meta, images, links,
  content, schema, structure, performance, mobile, commerce,
  accessibility. Each finding carries evidence — URL, measured
  value, tier — and a computed severity (critical/major/minor).
- Findings ranked by impact (severity + page type + pages sharing
  the issue + homepage linkage), with a one-line reason per score.

### 2. Synthesizer (the one LLM call in the audit path)
- Groups duplicate findings (30 missing-alt pages → one finding
  with a count), explains each in one plain-language sentence,
  writes a 3-line executive summary.
- Mechanical number guard: any number in the output that no
  checker measured is stripped (the sentence is dropped). A
  summary citing "47% of visitors leave" when no checker measured
  47% is a failed output.
- No model key → raw-findings mode: the report ships with checker
  findings only, labelled honestly in the UI.

### 3. Fixer (approved writes only)
- Fix diffs for the top 5 fixable findings: alt text (filename
  draft until the vision model lands), meta descriptions (120–160
  chars from the page's own content), product-description
  expansion (only facts from the product data — the guard rejects
  any new number or proper noun), image compression (deterministic
  WebP estimate with before/after sizes).
- Every diff has an approve button. Approving marks the fix
  approved — nothing is ever applied without approval, and there
  is no live Shopify Admin API write in Thursday scope.

### 4. Re-verification (the closed loop)
- After a fix is approved, the agent re-crawls the affected pages
  and confirms the finding is gone — or re-opens it. A fix that
  can't be verified is reported as unverified, never as done.

### 5. Politeness (a guardrail, not a courtesy)
- Page cap, rate limit, robots.txt, identifying User-Agent. The
  audit must be runnable against a stranger's store without being
  abusive. A crawl that hammers a merchant's store is a bug.

## Data model

```ts
Finding { id, check: "meta" | "images" | "links" | "content" |
  "schema" | "structure" | "performance" | "mobile" | "commerce" |
  "accessibility", severity: "critical" | "major" | "minor",
  title, detail, evidence: [{ url, selector?, measured, tier: 1|2 }],
  affectedUrls, pageType: "home" | "product" | "collection" |
  "blog" | "cart" | "page", impact: number, impactReason: string,
  fixKind: "alt-text" | "meta-description" | "description" |
  "image-compress" | null, status: "open" | "fixed-verified" |
  "fixed-unverified" | "reopened" }
PageFacts { url, tier: 1, title, metaDescription, canonical,
  headings: [{ level: 1|2|3, text }], images: [{ src, alt, width,
  height, sizeBytes, format }], links: [{ href, text, internal,
  status?, ok? }], jsonLd, productSchema: { hasProduct, hasPrice,
  hasAvailability, hasImage }, scripts, text, descriptionText,
  wordCount, favicon, viewportMeta, formCount, unlabeledInputs,
  emptyButtons, pageType, linkedFromHomepage, unreachable? }
RenderFacts { url, tier: 2, available, lcpMs, cls, tbtMs,
  pageWeightBytes, imageBytes, thirdPartyScriptCount,
  mobileOverflow, smallTapTargets, smallText, consoleErrors,
  renderedImages, renderedText, mobileScreenshot?, desktopScreenshot? }
FixDiff { findingId, kind, target, before, after,
  source: "model" | "deterministic", note, approved, verified }
AuditReport { url, mode: "agent" | "raw", pagesCrawled,
  pagesUnreachable, findings, groups, summary, explanations,
  fixes, renderAvailable, warnings, strippedSentences }
```

## v2 (after Thursday)

- Live Shopify Admin API write-back (dev store + access token) so
  approved fixes actually apply, then re-verify.
- Vision-model alt text (look at the image, don't draft from the
  filename).
- Contrast checking from rendered styles (Tier 2).
- Benchmark data across stores — which fixes actually move
  conversion — the durable moat (AGENT.md §6).
- Scheduled re-audits (weekly) with a diff of what changed.

## Acceptance criteria (Thursday night)

- [ ] Audit of the demo/dev store returns a ranked report with
      every finding carrying evidence, 0 invented findings on a
      5-finding manual spot-check.
- [ ] A planted broken link is found, severity critical, and
      re-verification confirms it after the fix.
- [ ] A product page with no meta description and a 2 MB hero
      image produces both findings with the measured values.
- [ ] Synthesizer groups 30 identical findings into one; the
      number guard strips an invented number (tests pass).
- [ ] Raw-findings mode ships the report with no LLM key, labelled.
- [ ] Politeness: 50-page audit completes with no 429s from the
      target and respects robots.txt (tests pass).
- [ ] `npm test` green; `npm run build` clean; README threat model
      written; deployed on Vercel (or localhost demo with the seam
      documented).
- [ ] No secrets in git history; no store data in logs; no live
      merchant store audited during development (fixture server only).
