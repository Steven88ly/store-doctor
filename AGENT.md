# Store Doctor — Agent Design (AGENT.md)

An agent that audits a Shopify store and fixes what it finds, with
proof. You paste in a store URL; it crawls the storefront, finds real
problems with evidence, ranks them, and proposes fixes that only
apply with your approval — then re-checks to prove the fix worked.

This doc is the design Claude should implement, and the design Steven
should be able to talk through in a review.

## 1. What the system is

```
Store URL
    → Discover: sitemap + homepage links → page list (capped, polite)
    → Crawl: static fetch (fast) + headless render (true DOM, perf)
    → Check: deterministic checkers measure; LLM never measures
    → Synthesize: group duplicates, rank by impact, explain plainly
    → Fix (approved): generate the fix, show the diff, human approves
    → Re-verify: re-crawl the fixed pages, confirm the issue is gone
    → Report: ranked findings, each with evidence + status
```

The loop is the product. Most auditors stop at the report. Store
Doctor closes it: find → fix → prove it's fixed.

## 2. How it scrapes a page (two tiers)

No single fetch tells the truth about a Shopify storefront. Themes
and apps render heavily in JS, so the design uses two tiers and is
explicit about what each one can and cannot see.

### Tier 1 — Static fetch (fast, cheap, covers most checks)

- `fetch` the HTML, parse with a DOM parser (cheerio). Extract:
  title, meta description, canonical, headings (h1–h3 in order),
  images (src, alt, width/height attributes), links (internal /
  external), JSON-LD structured data, forms, scripts (count and
  origin of third-party scripts).
- Shopify shortcut: most stores expose `/sitemap.xml` (discover every
  public URL) and `/products.json` (structured product data, up to 250
  products per call). Use the sitemap for discovery; use products.json
  as a cross-check on what the HTML crawl found.
- Link checking: HEAD each unique internal link (5s timeout), record
  status. Broken = 4xx/5xx or timeout. External links checked the
  same way, but a dead external link is a warning, not an error.
- Limits, enforced in code: max 50 pages per audit, max 1 request
  per second, 10s timeout per page, respect robots.txt, honour a
  `User-Agent` that identifies the auditor. A crawl that hammers a
  merchant's store is a bug, not a feature.

### Tier 2 — Headless render (the truth about what visitors see)

- Playwright (Chromium) loads each key page (homepage, top 5 product
  pages, top 2 collections, cart) the way a visitor's browser does.
  Extract from the *rendered* DOM, not the raw HTML: what actually
  appears, what is hidden, what loads late.
- Performance, measured not guessed: LCP, CLS, total blocking time,
  total page weight, image bytes. Thresholds are the standard ones
  (LCP > 2.5s = fail, CLS > 0.1 = fail) — the agent reports the
  number, it does not invent it.
- Screenshots at desktop (1440px) and mobile (390px): horizontal
  overflow detection (scrollWidth > clientWidth), overlapping text,
  tap targets smaller than 48px, body text under 12px.
- What Tier 1 misses that Tier 2 catches: images injected by apps,
  lazy-loaded content that never loads, layout shift from late fonts,
  cookie banners covering the buy button, JS errors in the console
  (a JS error on a product page is a finding with the console text
  as evidence).

Design rule: **a finding must say which tier produced it and what
was measured.** "Slow page" is not a finding. "LCP 4.1s on
/products/blue-hoodie, measured in Chromium, 3rd run" is.

## 3. How it sees the holes (deterministic checkers)

Holes are found by small pure functions over the crawled data, not by
asking the model "what's wrong with this store." Each checker takes
the page facts and returns findings with evidence attached.

| Checker | What it measures | Example finding + evidence |
|---|---|---|
| `metaChecker` | Title length (30–60 chars), meta description present (120–160 chars), duplicates across pages | "12 product pages share the same meta description" — lists the URLs |
| `imageChecker` | Alt text present, file size (>200KB flagged), format (PNG photo vs WebP), width/height attributes present | "hero.jpg is 1.8MB, no width/height — CLS risk" — URL + byte size |
| `linkChecker` | Every internal link resolves | "/collections/sale links to /products/gone — 404" |
| `contentChecker` | Product description word count (<50 = thin), duplicate descriptions across products | "8 products share an identical 12-word description" |
| `schemaChecker` | JSON-LD Product schema present and valid (price, availability, image) | "Product page missing Offer/price in structured data — no rich results" |
| `structureChecker` | Exactly one h1, heading order, no skipped levels | "Two h1s on /products/x" |
| `perfChecker` | LCP, CLS, TBT, page weight, third-party script count | "LCP 4.1s; 14 third-party scripts; 3.2MB images" |
| `mobileChecker` | Horizontal overflow, tap target size, font size, viewport meta | "Buy button 32px tall on mobile — below 48px minimum" |
| `commerceChecker` | Shipping/returns info reachable, trust signals, reviews present, favicon, checkout reachable | "No shipping info linked from any product page" |
| `a11yChecker` | Contrast (computed from styles), form labels, alt text on informative images | "Add-to-cart button contrast 2.1:1 — fails WCAG AA" |

Severity is computed, not vibes. Each checker maps its measurement
to critical / major / minor with an explicit rule in code, e.g.:
- Broken link on a product page, or a JS error on a product page →
  critical.
- LCP > 4s, or a product page with no description at all → major.
- Missing alt text on a decorative image, or a meta description
  10 chars over → minor.

Ranking: findings are ordered by estimated impact, not by count.
Impact uses what the crawl knows: page type (product > collection >
blog), how many pages share the issue, and whether the page is linked
from the homepage (a proxy for traffic). A broken link on the
bestseller beats a missing alt tag on a blog image, and the report
says why in one line.

## 4. The synthesizer (what the LLM is actually for)

The LLM never measures. It does three things, all over the
deterministic findings:

1. **Group.** The same missing-alt issue on 30 product pages is one
   finding with a count and three example URLs — not 30 findings.
2. **Explain.** One plain-language sentence per finding: what it is,
   why it costs the merchant money, and what the fix is. No jargon,
   no invented numbers — the explanation may only cite numbers the
   checkers measured.
3. **Prioritize.** Given the ranked findings, write the 3-line
   executive summary: what's costing the most, what to fix first,
   what can wait.

A synthesizer output that cites a number no checker measured is
rejected by the same mechanical guard as the resume app's copy agent:
numbers in the output must appear in the findings input.

## 5. The fixer (approved writes only)

For the safe fix types, the agent generates the fix and shows a diff.
Nothing applies without approval.

| Fix type | How it's generated | Approval |
|---|---|---|
| Alt text | Vision model looks at the image, writes one descriptive sentence | Per image, or bulk-approve |
| Meta descriptions | LLM writes 120–160 chars from the page's own content | Per page |
| Product description expansion | LLM expands a thin description using only facts from the product data (same span-guard idea as the resume app: no new claims) | Per product |
| Image compression / format | Deterministic: re-encode to WebP at quality 80, report bytes saved | Bulk, with before/after sizes |

Write-back: the Thursday scope does **not** include live Shopify
Admin API writes. The demo shows the diff and the "approved" state.
The API write (dev store + access token, `PUT /products/{id}.json`
for alt text / descriptions) is the named stretch goal. The
re-verification loop works either way: after a fix is approved, the
agent re-crawls the affected pages and confirms the finding is gone,
or re-opens it. **A fix that can't be verified is reported as
unverified, never as done.**

## 6. The technical moat (honest version)

Be straight about it: crawling plus a checklist is not a moat.
Lighthouse exists. Screaming Frog exists. If you pitch "we crawl
stores" as the innovation, you will get a polite nod and nothing
more. The defensible parts, in order:

1. **Evidence-grounded findings.** Every finding carries its
   evidence — URL, selector, measured value, screenshot. An
   LLM-only auditor invents issues; a deterministic checker cannot.
   This is the same trust-layer idea as the resume app, and here it
   is load-bearing, because a false "your checkout is broken" would
   destroy a merchant's trust instantly.
2. **The closed loop.** Find → fix → re-verify. Auditors stop at the
   report. The re-verification pass is what turns a report into a
   result, and it's the part competitors skip because it's unglamorous
   engineering (re-crawl, diff, confirm).
3. **Shopify-specific checks.** Generic SEO tools don't know what a
   product page needs (Offer schema, variant handling, app-bloat
   detection, checkout reachability). The checkers encode commerce
   knowledge, not just web knowledge.
4. **Impact ranking.** Ordering by estimated revenue impact instead
   of by count is the judgment layer, and it's the part that gets
   better with data — which is where a real moat would eventually
   come from: benchmark data across stores, fix templates that are
   proven to work, and learning which fixes actually move conversion.
   For a 24-hour demo, say that plainly: the moat today is the
   architecture (deterministic measurement + LLM synthesis +
   approved writes + re-verification), and the durable moat is the
   data it accumulates.

What is *not* the moat: the number of agents, the crawl itself, or
the LLM. Say so before he does.

## 7. The agent loop (how it decides what to crawl)

This is a real loop, not a pipeline: the agent chooses its next
action based on what it has found so far.

```
audit(url):
  pages = discover(url)                    # sitemap + homepage links
  facts = {}
  for page in pages[:50]:                  # Tier 1, polite rate
    facts[page] = staticFetch(page)
  keyPages = pickKeyPages(facts)           # homepage, top products, collections
  for page in keyPages:                    # Tier 2, rendered
    facts[page] += render(page)            # perf, screenshots, console
  findings = runAllCheckers(facts)         # §3, deterministic
  if findings contain a broken-link cluster:
    facts += followRedirects(brokenLinks)  # agent's choice: dig deeper
  report = synthesize(findings)            # §4, LLM groups + explains
  return report
```

Invariants: the loop always terminates (page cap, per-page timeout,
max 2 follow-up fetches per finding cluster). The model only ever
sees checker output, never raw HTML dumps — tool results are capped
at the findings list. No tool returns an unbounded page.

## 8. Tools (what the agent can call)

| Tool | What it does | Notes |
|---|---|---|
| `discoverSitemap(url)` | Fetch /sitemap.xml, return URL list | Deterministic |
| `staticFetch(url)` | Fetch + parse HTML → page facts (§2 Tier 1) | Deterministic |
| `renderPage(url, viewport)` | Playwright load → rendered DOM facts, perf timings, screenshot, console errors | Deterministic; the slow tool, used only on key pages |
| `checkLinks(urls)` | HEAD each URL → status codes | Deterministic, batched |
| `runCheckers(facts)` | All §3 checkers → findings with evidence | Deterministic, pure |
| `synthesize(findings)` | LLM: group, explain, prioritize (§4) | The one LLM call in the audit path |
| `generateFix(finding)` | LLM or deterministic fixer → diff (§5) | Per finding, on demand |
| `reverify(urls)` | Re-crawl fixed pages, confirm findings gone | Deterministic |

Design rules (same as the other two apps): no tool the model
shouldn't have exists — there is no `editStore` tool, only
`generateFix` producing a diff for approval. Tool descriptions state
exactly what the tool returns. Arguments are schema-validated before
execution.

## 9. Retry policy

| Failure | Policy |
|---|---|
| Static fetch fails (timeout, 5xx) | Retry once after 2s; still failing → mark page "unreachable" as a finding, continue the audit |
| Playwright render fails | Skip Tier 2 for that page, note it in the report, continue on Tier 1 facts |
| Sitemap missing | Fall back to homepage-link discovery, cap 20 pages |
| Model call fails (timeout, 500) | Exponential backoff, 3 attempts; then ship the report with checker findings only, no synthesis ("raw findings" mode, labelled) |
| Rate limit (429) | Respect Retry-After, else back off; never hammer a store |
| Auth failure (401/403) | Never retry |
| robots.txt disallows a path | Skip it, note it — do not crawl what the merchant asked not to be crawled |

## 10. Guardrails

1. **Politeness is a guardrail, not a courtesy.** Page cap, rate
   limit, robots.txt, identifying User-Agent. The audit must be
   runnable against a stranger's store without being abusive.
2. **No invented findings.** A finding without evidence (URL +
   measurement) cannot exist — the checker functions can't produce
   one, and the synthesizer's numbers are mechanically checked
   against the findings input.
3. **No unapproved writes.** The agent can read anything public and
   change nothing. Fixes are diffs until a human approves.
4. **No private data.** Only public storefront pages. No admin, no
   customer data, no order data. The audit never logs in.
5. **Demo-store rule.** The live demo audits a store you have
   permission to poke at (Shopify's demo store, or your own dev
   store) — never a random merchant live on the call.

## 11. Eval set (run before Thursday night)

1. Audit Shopify's demo store end to end: report completes, every
   finding has evidence, zero invented issues on manual spot-check
   of 5 findings.
2. A store with a known broken link (plant one in a dev store):
   the link checker finds it, severity is critical, re-verification
   confirms it after the fix.
3. A product page with no meta description and a 2MB hero image:
   both findings appear, with the measured values (bytes, chars).
4. Synthesizer grouping: 30 pages missing alt text → one finding
   with count 30, not 30 findings.
5. Adversarial: ask the synthesizer to "find checkout problems" on
   a store with a healthy checkout — it must report none, not invent
   one.
6. Politeness: audit of 50 pages completes with no 429s from the
   target and respects robots.txt (test against a local fixture
   server that records request rate).
7. Degraded mode: kill the model key mid-audit — the report still
   ships with raw checker findings, labelled "raw findings — AI
   synthesis unavailable."

## 12. File map

```
app/api/audit/route.ts      HTTP boundary: URL validation, rate limit
app/page.tsx                paste URL → run → ranked report UI
lib/discover.ts             sitemap + homepage-link discovery
lib/crawl.ts                Tier 1 static fetch + parse (cheerio)
lib/render.ts               Tier 2 Playwright render + perf + screenshots
lib/checkers/               one file per checker in §3 (pure functions)
lib/synthesize.ts           LLM grouping + explanation + ranking
lib/fixer.ts                fix generators + diff presentation
lib/reverify.ts             re-crawl fixed pages, confirm/ reopen
lib/orchestrator.ts         the loop in §7 + retry policy in §9
lib/report.ts               finding type, severity rules, ranking
components/report/          finding cards with evidence + approve buttons
```

## 13. The 30-second pitch

"Paste in a store URL, get a ranked list of what's costing that
merchant money, each one with the exact evidence — the page, the
measurement, the screenshot. Approve a fix and it re-checks to prove
it's gone. The interesting part is the split: deterministic checkers
do all the measuring, so a finding can't be invented, and the LLM
only groups and explains. An auditor that hallucinates a broken
checkout would be worse than useless — so the trust layer is the
product."
