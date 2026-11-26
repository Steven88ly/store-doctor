/**
 * Mechanical checks on model output (prompt-injection defence). Store
 * text reaches both LLM prompts, so whatever comes back is untrusted:
 * these run on every sentence before a merchant sees it. Shared by the
 * synthesizer and the fixer.
 */

/** A link, bare domain, email address, or markup — never legitimate in our copy. */
export function hasLinkOrMarkup(text: string): boolean {
  if (/[<>]|\]\(|\[[^\]]*\]/.test(text)) return true; // HTML / markdown
  if (/https?:|www\./i.test(text)) return true;
  if (/\S+@\S+\.\S+/.test(text)) return true; // email
  // bare domain: label(s) + a TLD of letters ("evil.example", "shop.co.uk")
  return /\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\b/i.test(text);
}

/**
 * Spelled-out statistics dodge a digit-based number guard ("half of
 * visitors", "ten times slower"). "one" is left alone — it's ordinary
 * English ("each one", "one image").
 */
const NUMBER_WORDS =
  /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|hundreds|thousand|thousands|million|millions|billion|half|halves|quarter|third|thirds|twice|double|doubles|triple|dozen|dozens|percent|percentage)\b/i;

export function hasNumberWord(text: string): boolean {
  return NUMBER_WORDS.test(text);
}

/** Remove "double-quoted" (or “curly-quoted”) segments: that's where checkers put store text. */
export function withoutQuotedStoreText(text: string): string {
  return text.replace(/"[^"]*"/g, " ").replace(/“[^”]*”/g, " ");
}

/** Truncate untrusted text for a prompt (cost and injection surface). */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
