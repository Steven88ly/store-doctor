/**
 * Fixer (AGENT.md §5): generates the fix for a finding and shows
 * it as a diff. Nothing applies without approval — there is no
 * `editStore` tool, only diffs. Live Shopify Admin API write-back
 * is out of scope for Thursday; the demo shows the diff and the
 * "approved" state, and re-verification proves the fix worked.
 *
 * Fix types:
 * - alt-text: one descriptive sentence per image. Without a model,
 *   a filename-derived draft (labelled as such, review before
 *   applying). A vision model is the real implementation (v2).
 * - meta-description: 120–160 chars from the page's own content.
 * - description: expand a thin product description using ONLY facts
 *   from the product data — the same guard as the resume app's copy
 *   agent: a new number or proper noun is rejected mechanically.
 * - image-compress: deterministic estimate — WebP at quality 80,
 *   with before/after byte sizes. Estimated, and labelled as such.
 */

import type { PageFacts } from "./crawl";
import type { Finding } from "./report";
import type { ModelCall } from "./model";
import { hasLinkOrMarkup, hasNumberWord } from "./textGuards";

export const FIXER_SYSTEM_PROMPT = `You write store fixes. One rule: you may only use facts from the product data given to you. Never invent a material, a benefit, a number, or a claim that is not in the input. If the input does not support a sentence, leave it out.

Output strict JSON, nothing else: { "text": "..." }.
- For a meta description: 120–160 characters, plain language, from the page title and content.
- For a product description: 3–5 sentences expanding the thin description, using only the facts in the input. Start each sentence with a word that already appears in the product data, so the mechanical guard does not mistake ordinary sentence-initial capitalisation for a new claim.`;

export interface FixDiff {
  findingId: string;
  kind: NonNullable<Finding["fixKind"]>;
  /** What the fix applies to: image src, page URL, product URL. */
  target: string;
  before: string;
  after: string;
  /** "model" = LLM wrote it; "deterministic" = computed, not written. */
  source: "model" | "deterministic";
  note: string;
  approved: boolean;
  /** Set by re-verify: true once the fix is confirmed live. */
  verified: boolean;
}

/** Numbers (digit sequences) and capitalised words in a text. */
export function factTokens(text: string): { numbers: Set<string>; properNouns: Set<string> } {
  const numbers = new Set<string>(text.match(/\d[\d.,%]*/g) ?? []);
  const properNouns = new Set<string>(
    (text.match(/\b[A-Z][a-zA-Z0-9+.#-]{1,}\b/g) ?? []).filter(
      (w) => !["I", "A"].includes(w),
    ),
  );
  return { numbers, properNouns };
}

/**
 * Common English words that are capitalised only because they start
 * a sentence. These are never proper-noun claims, so the guard
 * forgives them. Anything else capitalised — "Merino", "Shopify",
 * "Titanium" — is a claim and must appear in the product data.
 */
const COMMON_SENTENCE_WORDS = new Set([
  "a", "an", "the", "this", "that", "these", "those", "it", "its",
  "with", "without", "and", "but", "or", "for", "from", "in",
  "on", "at", "to", "of", "by", "as", "is", "are", "was", "were",
  "our", "your", "their", "his", "her", "each", "every", "all",
  "both", "made", "cut", "built", "designed", "perfect", "ideal",
  "great", "soft", "warm", "light", "easy", "simple", "free",
]);

/**
 * Mechanical guard for description expansion (same idea as the
 * resume app's copy agent): every number and proper noun in the
 * expanded text must already appear in the product data. Returns
 * the violations — empty means clean. Sentence-initial common
 * words ("This", "The", "With") are forgiven; a capitalised word
 * that is not a common word is a claim.
 */
export function validateExpansion(expanded: string, productFacts: string): string[] {
  const violations: string[] = [];
  const shown = factTokens(expanded);
  const source = factTokens(productFacts);
  const sourceLower = new Set(
    productFacts.toLowerCase().match(/[a-z0-9+.#-]+/g) ?? [],
  );
  for (const n of shown.numbers) {
    if (!source.numbers.has(n)) violations.push(`adds number "${n}" not in the product data`);
  }
  for (const w of shown.properNouns) {
    if (COMMON_SENTENCE_WORDS.has(w.toLowerCase())) continue;
    if (!source.properNouns.has(w) && !sourceLower.has(w.toLowerCase())) {
      violations.push(`adds proper noun "${w}" not in the product data`);
    }
  }
  return violations;
}

/**
 * Guard for model-written meta descriptions. The prompt carries
 * store-controlled page text, so the draft is untrusted output: a
 * store (or anything injected into its page) could steer it toward a
 * link, markup, or a claim. Plain text only, 120–160 chars, no URLs,
 * domains, emails or markup, and no number or proper noun the page
 * didn't already contain (validateExpansion). Returns violations.
 */
export function validateMetaDraft(draft: string, pageText: string): string[] {
  const v: string[] = [];
  if (draft.length < 120 || draft.length > 160) v.push(`length ${draft.length} outside 120–160`);
  if (hasLinkOrMarkup(draft)) v.push("contains a link, domain, email or markup");
  if (hasNumberWord(draft)) v.push("contains a spelled-out number");
  return [...v, ...validateExpansion(draft, pageText)];
}

function humanizeFilename(src: string): string {
  const base = src.split("/").pop()?.split("?")[0] ?? "";
  return base
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function metaFromText(title: string | null, text: string): string {
  const seed = [title, text].filter(Boolean).join(". ").replace(/\s+/g, " ").trim();
  if (seed.length <= 160) return seed;
  const cut = seed.slice(0, 157);
  return `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

/**
 * Generate fix diffs for the fixable findings in a report. Only
 * the top 5 fixable findings get diffs — the rest are listed as
 * findings without a proposed fix. Without a model, drafts are
 * deterministic and labelled as such.
 */
export async function generateFixes(
  findings: Finding[],
  pages: PageFacts[],
  callModel: ModelCall | null,
): Promise<FixDiff[]> {
  const fixable = findings.filter((f) => f.fixKind !== null).slice(0, 5);
  const diffs: FixDiff[] = [];

  for (const finding of fixable) {
    const page = pages.find((p) => p.url === finding.affectedUrls[0]);
    if (!page) continue;

    if (finding.fixKind === "alt-text") {
      const img = page.images.find((i) => i.alt === null || i.alt.trim() === "");
      if (!img) continue;
      const draft = humanizeFilename(img.src);
      diffs.push({
        findingId: finding.id,
        kind: "alt-text",
        target: img.src,
        before: "(no alt text)",
        after: draft,
        source: "deterministic",
        note: "Drafted from the filename — review before applying. A vision model is the real implementation (v2).",
        approved: false,
        verified: false,
      });
    }

    if (finding.fixKind === "meta-description") {
      let after: string;
      let source: "model" | "deterministic" = "deterministic";
      if (callModel) {
        try {
          const raw = await callModel({
            system: FIXER_SYSTEM_PROMPT,
            user: JSON.stringify({ task: "meta-description", title: page.title, content: page.text.slice(0, 500) }),
            json: true,
            task: "fix:meta-description",
          });
          const parsed = JSON.parse(raw) as { text?: unknown };
          const sourceText = [page.title, page.text.slice(0, 500)].filter(Boolean).join(" ");
          if (typeof parsed.text === "string" && validateMetaDraft(parsed.text, sourceText).length === 0) {
            after = parsed.text;
            source = "model";
          } else {
            after = metaFromText(page.title, page.text.slice(0, 500));
          }
        } catch {
          after = metaFromText(page.title, page.text.slice(0, 500));
        }
      } else {
        after = metaFromText(page.title, page.text.slice(0, 500));
      }
      diffs.push({
        findingId: finding.id,
        kind: "meta-description",
        target: page.url,
        before: page.metaDescription ?? "(no meta description)",
        after,
        source,
        note: source === "model" ? "Written by the fixer agent from the page's own content." : "Drafted from the page text — review before applying.",
        approved: false,
        verified: false,
      });
    }

    if (finding.fixKind === "description") {
      const productFacts = [page.title, page.descriptionText, page.text.slice(0, 1000)].filter(Boolean).join(" ");
      let after: string | null = null;
      let source: "model" | "deterministic" = "deterministic";
      if (callModel) {
        try {
          const raw = await callModel({
            system: FIXER_SYSTEM_PROMPT,
            user: JSON.stringify({ task: "description", productFacts }),
            json: true,
            task: "fix:description",
          });
          const parsed = JSON.parse(raw) as { text?: string };
          if (parsed.text) {
            const violations = validateExpansion(parsed.text, productFacts);
            // Spelled-out numbers and links slip past the token guard.
            if (hasNumberWord(parsed.text)) violations.push("spelled-out number");
            if (hasLinkOrMarkup(parsed.text)) violations.push("link or markup");
            if (violations.length === 0) {
              after = parsed.text;
              source = "model";
            }
          }
        } catch {
          after = null;
        }
      }
      if (!after) continue; // No safe expansion — list the finding without a fix.
      diffs.push({
        findingId: finding.id,
        kind: "description",
        target: page.url,
        before: page.descriptionText ?? "(no description)",
        after,
        source,
        note: "Expanded using only facts from the product data — the guard rejected any new claims.",
        approved: false,
        verified: false,
      });
    }

    if (finding.fixKind === "image-compress") {
      const img = page.images.find(
        (i) => i.sizeBytes !== null && i.sizeBytes > 200 * 1024,
      );
      if (!img || img.sizeBytes === null) continue;
      // Estimate: WebP at quality 80 is roughly 30% of a PNG and
      // 70% of a JPEG of the same image. Labelled as an estimate.
      const ratio = img.format === "png" ? 0.3 : 0.7;
      const afterBytes = Math.round(img.sizeBytes * ratio);
      diffs.push({
        findingId: finding.id,
        kind: "image-compress",
        target: img.src,
        before: `${Math.round(img.sizeBytes / 1024)} KB (${img.format ?? "unknown format"})`,
        after: `~${Math.round(afterBytes / 1024)} KB (WebP, quality 80)`,
        source: "deterministic",
        note: `Estimated saving of ~${Math.round((img.sizeBytes - afterBytes) / 1024)} KB. Re-encode to WebP at quality 80.`,
        approved: false,
        verified: false,
      });
    }
  }

  return diffs;
}
