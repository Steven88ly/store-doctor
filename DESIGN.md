# Store Doctor — Design spec (for Claude)

Store Doctor has its own look now (it no longer shares the
Wealthsimple-style system with FinCoach and the resume app). The
landing works like a chat app's empty state: a quiet canvas, one
question, one composer. Clinical neutrals, one healthy-signal green,
light by default and dark when the system asks for it.

## Page structure — the audit app (two screens, desktop-first, works on mobile)

**Screen 1 — landing:** chat-style. "Store Doctor" wordmark top-left;
the question "What's costing this store money?" centred above a
720px composer (URL field + round send button). A vital-signs line
runs along the composer's top edge: flat until the URL is valid, then
it draws one heartbeat and the send button turns green. Under the
composer: "Ready to audit {host}" or the error. The politeness note
is the footer line. Bare hosts ("shop.example.com") get https:// added.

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

## Visual tokens

- **Type:** Bricolage Grotesque (display: greeting, wordmark, h1/h2,
  600 weight, tight tracking) + IBM Plex Sans (UI and body, 15px) +
  IBM Plex Mono (code in evidence only). All via `next/font`, self-
  hosted. Sentence case everywhere — no all-caps labels. Numbers
  tabular-nums.
- **Colour** (light / dark, tokens in `app/globals.css`): Canvas
  #FFFFFF / #0E1318, Surface #F4F6F7 / #161D24, Line #E1E5E9 /
  #26313C, Ink #17202B / #E5EAEF, Slate (muted) #5A6573 / #97A3B0,
  Pulse (accent) #0F9D74 / #34D39E. Severity critical #B91C1C /
  #F87171, major #B45309 / #FBBF24, minor #57606B / #9CA3AF. The
  accent is for the one "go" action, the trace, focus rings, progress
  and "fixed" states — nothing else. No decorative gradients.
- **Buttons:** pills. Primary is Ink fill; secondary is a 1px outline.
  The landing send button is a 40px green circle with an arrow icon.
- **Shape:** composer 24px radius, cards 16px, inputs 10px. Hairline
  borders, no card shadows. Finding cards keep a 4px severity left
  border. The store preview stays white in both themes — it's the
  store's own page.
- **Evidence:** small muted text in a bordered box, one line per
  item — URL, selector, measured value, tier. Easy to read, not hidden.
- **Diffs:** Before on a red wash, After on a green wash (tokens
  `--bad-*` / `--ok-*`, themed). Don't bury the diff.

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
- **Cut:** no dark-mode toggle (dark follows the system), no motion
  beyond 150ms hovers, the landing heartbeat and the existing live-audit
  cues, all off under reduced motion. No extra pages, no charts. If it doesn't help a reviewer
  judge the engineering, it doesn't ship Thursday.
