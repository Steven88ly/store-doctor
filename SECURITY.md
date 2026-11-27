# Security

Store Doctor fetches URLs that users supply, crawls third-party
websites, renders their HTML, and passes their text to an LLM. This
document is the threat model, the results of the most recent security
review, and the risks accepted for now.

## Reporting a vulnerability

Please report security issues privately through GitHub's
[security advisories](../../security/advisories/new) rather than in a
public issue.

## Threat model

Assets: the LLM API key, the server's network position (it must never
become a proxy into private networks), the audited store's goodwill
(politeness), and the trustworthiness of the report.

- **Key leak** → the key lives only in server environment variables
  (`OPENAI_API_KEY`, read in `lib/orchestrator.ts`), never in the client
  bundle (there are no `NEXT_PUBLIC_` variables). `.gitignore` ignores
  every `.env*` file except the template.
- **SSRF** (making the server request `169.254.169.254`, localhost or a
  private network) → every request (crawl, link checks, image sizes,
  previews and the Tier 2 browser) goes through one policy: the audited
  store's origin or a public URL. "Public" means not in any IANA
  special-use range (`lib/ipRanges.ts`: CIDR math for IPv4 and IPv6,
  including IPv4-mapped/compatible and NAT64) and not an internal name
  (`localhost.`, `*.internal`, single-label hosts and so on). Redirects
  are followed by hand and every hop is re-checked (`safeFetch` in
  `lib/urlGuard.ts`). At each API boundary the store's hostname must
  also resolve only to public addresses (DNS rebinding).
- **Hostile store HTML in the preview** → `lib/snapshot.ts` strips
  scripts, frames, `on*` handlers, `javascript:` URLs, meta refresh,
  form actions and the app's own pin markers; injects a CSP
  (`script-src 'none'`, `base-uri` pinned to the store); and renders the
  page in `<iframe srcdoc sandbox="allow-same-origin">` without
  `allow-scripts`.
- **Prompt injection via store text** (link text, headings and console
  errors reach the synthesizer as quoted evidence; page text reaches the
  fixer) → prompts mark quoted text as untrusted data and are capped
  (top 40 findings, 200 characters per string, `max_tokens`, 30 s
  timeout). Every output sentence is checked mechanically: numbers must
  have been measured by a checker (numbers inside quoted store text
  don't count), and links, domains, emails, markup and spelled-out
  statistics are dropped. A claim guard (`lib/claimGuard.ts`) also drops
  any sentence raising an issue topic (checkout, shipping, security,
  speed…) that no finding supports — the summary is held to the whole
  report, each explanation to its own finding. Fixer drafts get the
  same checks plus a no-new-facts guard, and fall back to deterministic
  drafts on failure.
- **Abuse and politeness** → per-IP rate limits (audit 10/min, preview
  60/min, re-verify 20/min), one audit per store at a time, JSON-only
  same-site POSTs (CSRF protection), RFC 9309 robots.txt handling
  (wildcards, Allow, the app's own user-agent group, 5xx treated as
  disallow-all, `Disallow: /` ends the audit), a 50-page cap, 1 request
  per second, a 240-request budget and a 250 s deadline per audit, 5 MB
  caps on pages and sitemaps, and the crawl stops if the client
  disconnects. Hitting a limit skips work with a warning; it never
  creates a finding.
- **Hallucinated findings** → checkers measure deterministically, every
  finding carries evidence, and the synthesizer can't add explanations
  for findings that don't exist.
- **Tier 2 browser** (runs the store's JavaScript) → the Chromium
  sandbox stays on everywhere it can run. Every request the page makes
  is routed through the same URL policy; service workers and
  WebSockets are blocked; Chromium is launched with an allowlisted
  environment, so API keys and tokens never reach the browser process.
  Only on Vercel (no user namespaces, so no sandbox) does it run with
  `--no-sandbox`, and only with the explicit `PLAYWRIGHT_NO_SANDBOX=1`
  (`launchPlan` in `lib/render.ts`; see accepted risks).
- **App hardening** → `frame-ancestors 'none'` and `X-Frame-Options`,
  `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, no
  `X-Powered-By`. Errors are logged by class and code only, with no
  store data.

## Security review — November 2026

Reviewed against the OWASP Top 10, the OWASP API Security Top 10 and
the OWASP Top 10 for LLM Applications, plus a secrets scan of the
working tree and full git history and a dependency audit. Every fix
landed with a test written first.

| # | Finding | Status | Test |
|---|---|---|---|
| 1 | Crawler followed redirects (SSRF) | Fixed | `tests/safeFetch.test.ts` |
| 2 | Link checks and image HEAD requests could target private IPs | Fixed (same policy) | `tests/safeFetch.test.ts` |
| 3 | Hostname blocklist gaps (`localhost.`, `100.64/10`, NAT64, `.internal`) | Fixed | `tests/urlGuard.test.ts` |
| 4 | DNS rebinding (public name resolving to a private IP) | Fixed at the API boundary | `tests/urlGuard.test.ts` |
| 5 | Unbounded response bodies (pages, sitemaps, robots.txt, previews) | Fixed | `tests/crawlLimits.test.ts`, `tests/robots.test.ts` |
| 6 | Many concurrent audits of one store | Fixed (per-host lock) | `tests/urlGuard.test.ts` |
| 7 | No request budget, deadline or cancellation | Fixed | `tests/budget.test.ts` |
| 8 | robots.txt: `Disallow: /` ignored, no wildcards/Allow/UA group, 5xx treated as allow | Fixed | `tests/robots.test.ts` |
| 9 | CSRF on the JSON APIs (text/plain form POST) | Fixed | `tests/urlGuard.test.ts` |
| 10 | Raw errors in logs | Fixed | `tests/urlGuard.test.ts` |
| 11 | Fixer meta-description draft steerable by page text | Fixed | `tests/fixer.test.ts` |
| 12 | Synthesizer: injected text, planted numbers, number words, prompt size | Fixed | `tests/synthesize.test.ts` |
| 13 | Number guard dropped every sentence ending in a number | Fixed | `tests/synthesize.test.ts` |
| 14 | Tier 2: `--no-sandbox`, unrestricted requests | Fixed | `tests/renderSecurity.test.ts` |
| 15 | Store HTML could forge or hide preview pins | Fixed | `tests/snapshot.test.ts` |
| 16 | No app security headers | Fixed | `tests/headers.test.ts` |
| 17 | Rate-limiter state never pruned | Fixed | `tests/urlGuard.test.ts` |
| 18 | Re-verify reported broken links and Tier 2 findings as "fixed" without checking | Fixed | `tests/reverify.test.ts`, `tests/reverify-store.test.ts` |
| 19 | Browser process inherited the server environment (API key) | Fixed (allowlisted env) | `tests/renderSecurity.test.ts` |
| 20 | App CSP `base-uri 'self'` (from #16) was inherited by the srcdoc preview and broke its store images | Fixed (directive removed from the app CSP; the preview pins its own) | `tests/headers.test.ts` |

Secrets scan (working tree, full git history, built client bundle): clean.

## Accepted risks

- **Chromium runs without its sandbox on Vercel.** Serverless
  functions can't provide the user namespaces the sandbox needs. The
  render executes the audited store's JavaScript, so a Chromium exploit
  would run in the function. Mitigations: an explicit opt-in env var
  (otherwise Tier 2 stays off), no secrets in the browser's
  environment, every browser request checked against the URL policy,
  no service workers or WebSockets, and short-lived function instances.
  The stronger fix is a separate render worker with no access to the
  app's secrets at all.
- **DNS can change between the check and the connection** (a
  time-of-check gap). Closing it needs connect-time IP pinning (an
  undici `Agent` with a guarded `lookup`). Hostname and per-hop redirect
  checks still apply.
- **`/api/snapshot` fetches any public page**, not only audited ones. It
  is rate-limited, public-only, makes one request per call and returns
  sanitized HTML. Binding it to audited origins needs signed tokens.
- **The preview loads the store's images and CSS in the viewer's
  browser**, so a tracking pixel can see the viewer's IP. The referrer
  is suppressed; a strict `img-src` would break most previews.
- **Description expansion can't catch lowercase invented claims**
  ("waterproof"). Numbers, proper nouns, number words and links are
  caught, and drafts are never applied without approval.
- **Rate limits and the per-store lock are per server instance**
  (in-memory). Production use needs a shared store or platform-level
  rate limiting.
- **Dependencies:** `npm audit` reports `postcss` (high) via `next`
  (moderate). PostCSS runs at build time only, on the app's own CSS.
  The fix requires a Next.js major upgrade.
