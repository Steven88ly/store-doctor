# Store Doctor — Design spec (for Claude)

Same visual direction as FinCoach and the resume app (DESIGN.md
there): one system, three apps. A reviewer opening all three
projects should feel the same hand. Wealthsimple-inspired — warm
paper neutrals, editorial serif display type with a quiet sans for
UI, dark pill buttons, hairline dividers, generous whitespace.
Inspired by, not a copy: no logo, no Wealthsimple wordmark, no
proprietary fonts (Tiempos and The Future are commercial — use the
free stand-ins below), no brand assets.

## Page structure — the audit app (two screens, desktop-first, works on mobile)

**Screen 1 — landing:** items 1–3 below, single 760px column.

**Screen 2 — workspace** (after the audit returns): full width.
- **Top bar:** wordmark + store host, "14 issues — 3 critical,
  6 major", pages crawled, Tier 2 / raw-mode notes as outlined
  pills, "New audit" dark pill.
- **Left (~60%) — store preview:** page picker (each page with its
  issue count) and "Open live ↗"; a sanitized snapshot of the page
  with every finding outlined in its severity colour and pinned with
  its number (the same number as its card). Findings with nothing to
  point at (missing meta, missing schema) sit in a "Not visible on
  the page" strip of numbered chips above the frame. Clicking a pin,
  outlined element or chip selects the finding; clicking a store link
  to another crawled page switches the preview.
- **Right (~40%) — report:** summary card (items 4) then finding
  cards (item 5) with a number chip. Clicking a card, or "Show on
  store", switches the preview to that finding's page and scrolls
  the element into view.
- Under 900px the panes stack: preview first at 65vh, report below.

The items below are the building blocks of both screens.

1. **Header** — "Store Doctor" wordmark, one line: "Paste in a
   store URL. Get a ranked list of what's costing that merchant
   money — each finding with the exact evidence."
2. **URL card** — URL input, "Run audit" dark pill button.
   Disabled until a valid-looking URL is entered. The politeness
   note sits under it: "Public storefront pages only — no login,
   no admin access. Max 50 pages, 1 request per second."
3. **Progress** — while the audit runs, a line saying what it's
   doing ("Crawling 12/34…", "Rendering key pages…"). A crawl
   takes a minute minimum by design — silence looks like a hang.
4. **Summary card** — "14 issues — 3 critical, 6 major", pages
   crawled, Tier 2 status ("Tier 2 render included" or "Tier 2
   render unavailable — Tier 1 facts only"), mode ("Raw findings
   mode" when the model is down), and the 3-line executive
   summary. Warnings listed underneath.
5. **Finding cards** — one per finding, ranked. Severity badge
   (critical red / major amber / minor grey), title, one
   plain-language explanation, impact line ("Impact 130 —
   critical + product page, 7 pages, linked from homepage"),
   evidence list (URL, selector, measured value, tier), and — for
   fixable findings — the diff (Before / After) with an approve
   button. Approving shows "Approved — re-verification runs on
   the next audit" instead of the button.

## Visual tokens (shared with FinCoach + resume app)

- **Type:** serif display + sans body. Display (name, section
  headings): a warm serif — Fraunces or Newsreader from Google
  Fonts, Georgia as the fallback — 32px for the page title, 20px
  semibold for card headings. Body and UI: Inter if available,
  else system-ui, 14–15px. Numbers always tabular-nums.
- **Colour:** warm paper, not cool white. Background Linen Cream
  (#FAF8F5), cards Paper White (#FCFCFC), hairline borders Stone
  (#E4E2E1), text Graphite Ink (#32302F — warm, not pure black),
  muted text Pebble (#686664). Severity: critical #B91C1C, major
  #B45309, minor #57534E. No gradients, no purple AI glow.
- **Buttons:** dark pill buttons — Charcoal (#09090A) fill, Paper
  White text, fully rounded (pill radius), no shadow. Secondary
  buttons are outlined pills (1px Graphite border, transparent
  fill). No square buttons anywhere.
- **Spacing:** 24px card padding, 24px gaps between cards, max
  width 760px centred. Cards: 12px radius, 1px hairline border,
  no shadows. Finding cards get a 4px left border in their
  severity colour. Whitespace carries the hierarchy.
- **Evidence:** small muted text in a bordered box, one line per
  evidence item — URL, selector, measured value, tier. The
  evidence is the product; make it easy to read, not hidden.
- **Diffs:** Before in a light-red wash, After in a light-green
  wash, monospace-free plain text. The diff is the thing a reviewer
  will look at — don't bury it.

## States (all must exist — a demo with no error state looks unfinished)

- **Loading:** "Auditing…" on the button, disabled inputs, a
  progress line that updates (pages crawled, current check).
  Audits take a minute by design — show that something is happening.
- **Raw-findings mode:** the summary card says "Raw findings mode
  — AI synthesis unavailable" plainly. The report is still complete;
  the synthesis is what the LLM adds on top.
- **Tier 2 unavailable:** "Tier 2 render unavailable — Tier 1
  facts only" in the summary card. Perf/mobile/a11y findings are
  absent, and the report says why instead of pretending.
- **Invalid URL / audit error:** plain-language error, no stack
  trace. "Not a valid URL" / "Only public store URLs can be
  audited."
- **Rate limited:** "Too many requests — try again in a minute."

## Rules

- Every finding on the report carries evidence. A finding without
  evidence doesn't ship — the checkers can't produce one.
- No finding is ever shown without its severity, its impact score,
  and the one-line reason for that score.
- Approving a fix never applies it in Thursday scope — the button
  marks approval and notes re-verification. Don't imply a live
  write happened.
- Mobile: cards stack, evidence wraps, the diff stays readable.
  No horizontal overflow.
- Accessibility: labels on every input, focus-visible outlines,
  sufficient contrast on muted text, heading order h1 → h2 → h3.
- **Cut:** no dark-mode toggle, no animations beyond a 150ms
  hover, no extra pages, no charts. If it doesn't help a reviewer
  judge the engineering, it doesn't ship Thursday.
