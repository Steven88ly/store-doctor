/**
 * Store preview snapshots for the workspace (left pane). Pure
 * functions over HTML — the route does the one fetch.
 *
 * Store HTML is untrusted. Defence in depth:
 *   1. sanitizeSnapshot strips everything that can run or navigate
 *      (scripts, handlers, javascript: URLs, frames, refresh, forms);
 *   2. it injects a CSP meta with script-src 'none';
 *   3. the client renders it in <iframe srcdoc sandbox="allow-same-origin">
 *      with no allow-scripts, so even a missed vector can't execute.
 *
 * locateMarks tags the elements the checkers' evidence points at with
 * data-sd="<finding numbers>". It never builds a CSS selector from
 * input: it parses the known evidence shapes and compares resolved
 * URLs element by element, so a hostile selector string can't match
 * more than it should or throw.
 */

import * as cheerio from "cheerio";
import { USER_AGENT, FETCH_TIMEOUT_MS } from "./crawl";
import { BlockedUrlError, parseStoreUrl, publicOnly, safeFetchWithUrl } from "./urlGuard";
import { readCapped } from "./readCapped";

export const SNAPSHOT_MAX_BYTES = 3 * 1024 * 1024;

const REMOVE = "script, noscript, iframe, frame, frameset, object, embed, applet, base, portal, meta[http-equiv]";
const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction", "srcset", "poster", "data", "style", "background"]);

const CSP = "script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'";

export function sanitizeSnapshot(html: string, pageUrl: string): string {
  if (Buffer.byteLength(html, "utf8") > SNAPSHOT_MAX_BYTES) {
    throw new Error("Preview too large");
  }
  const $ = cheerio.load(html);
  $(REMOVE).remove();

  $("*").each((_, el) => {
    if (el.type !== "tag") return;
    for (const name of Object.keys(el.attribs)) {
      const lower = name.toLowerCase();
      const value = el.attribs[name] ?? "";
      // Our pin markers are ours alone: a store can't plant fake pins
      // or hide the real ones (review N11).
      if (lower.startsWith("data-sd") || (lower === "id" && /^sd-/i.test(value))) {
        delete el.attribs[name];
        continue;
      }
      if (lower === "class" && /(^|\s)sd-/i.test(value)) {
        const kept = value.split(/\s+/).filter((c) => c && !/^sd-/i.test(c)).join(" ");
        if (kept) el.attribs[name] = kept;
        else delete el.attribs[name];
        continue;
      }
      if (lower.startsWith("on")) {
        delete el.attribs[name];
      } else if (URL_ATTRS.has(lower) && /(java|vb)script\s*:/i.test(value.replace(/[\s\u0000-\u001f]/g, ""))) {
        delete el.attribs[name];
      }
    }
  });

  // Forms would submit to the store (or anywhere) — make them inert.
  $("form").removeAttr("action").removeAttr("method").removeAttr("target");
  $("button, input").removeAttr("formaction").removeAttr("formtarget");
  // Lazy images rely on the store's JS, which won't run: promote data-src.
  $("img[data-src]").each((_, el) => {
    const $el = $(el);
    if (!$el.attr("src")) $el.attr("src", $el.attr("data-src") ?? "");
  });

  const head = $("head");
  head.prepend(`<base href="${escapeAttr(pageUrl)}">`);
  // base-uri pins <base> to the store's own origin: ours is allowed
  // (assets must resolve against the store, not this app), nothing else.
  const origin = new URL(pageUrl).origin;
  head.prepend(`<meta http-equiv="Content-Security-Policy" content="${CSP}; base-uri ${escapeAttr(origin)}">`);
  return $.html();
}

export interface Mark {
  /** Finding number shown on the pin (its rank in the report). */
  n: number;
  /** The checker's evidence selector, if any. */
  selector?: string;
}

export interface LocateResult {
  html: string;
  located: number[];
  pageLevel: number[];
}

type Matcher = (el: cheerio.Cheerio<any>, $: cheerio.CheerioAPI) => boolean;

const lastSegment = (u: string) => u.split("/").pop() ?? u;
const noSlash = (u: string) => u.replace(/\/+$/, "");

function resolve(raw: string | undefined, base: string): string | null {
  if (!raw) return null;
  try {
    return new URL(raw, base).href;
  } catch {
    return null;
  }
}

/** Parse the evidence selector shapes the checkers emit. */
function matcherFor(selector: string | undefined, pageUrl: string): { tag: string; match: Matcher } | null {
  if (!selector) return null;
  if (selector === "h1") return { tag: "h1", match: () => true };

  const img = /^img\[src="([^"]*)"\]$/.exec(selector);
  if (img) {
    // image.ts / a11y.ts use the last path segment of the resolved src.
    const want = img[1];
    return {
      tag: "img",
      match: (el) => {
        const abs = resolve(el.attr("src") || el.attr("data-src"), pageUrl);
        return abs !== null && lastSegment(abs) === want;
      },
    };
  }

  const a = /^a\[href="([^"]*)"\]$/.exec(selector);
  if (a) {
    const want = noSlash(a[1]);
    return {
      tag: "a",
      match: (el) => {
        const abs = resolve(el.attr("href"), pageUrl);
        return abs !== null && noSlash(abs) === want;
      },
    };
  }
  return null;
}

export function locateMarks(html: string, pageUrl: string, marks: Mark[]): LocateResult {
  const $ = cheerio.load(html);
  const located = new Set<number>();
  const pageLevel: number[] = [];
  const tags = new Map<any, number[]>();

  for (const mark of marks) {
    const m = matcherFor(mark.selector, pageUrl);
    let hit = false;
    if (m) {
      $(m.tag).each((_, node) => {
        const el = $(node);
        if (!m.match(el, $)) return;
        hit = true;
        const list = tags.get(node) ?? [];
        if (!list.includes(mark.n)) list.push(mark.n);
        tags.set(node, list);
      });
    }
    if (hit) located.add(mark.n);
    else if (!pageLevel.includes(mark.n)) pageLevel.push(mark.n);
  }

  for (const [node, ns] of tags) $(node).attr("data-sd", ns.sort((x, y) => x - y).join(","));
  return { html: $.html(), located: [...located], pageLevel: pageLevel.filter((n) => !located.has(n)) };
}

export type SnapshotFetch = { ok: true; html: string; finalUrl: string } | { ok: false; error: string };

/**
 * One page fetch for the preview, through safeFetch: every redirect
 * hop goes back through the public-URL guard before it's requested.
 */
export async function fetchSnapshotHtml(url: string, fetchFn: typeof fetch = fetch): Promise<SnapshotFetch> {
  const guard = parseStoreUrl(url);
  if (!guard.ok) return { ok: false, error: guard.error };
  let res: Response;
  let finalUrl: string;
  try {
    ({ res, finalUrl } = await safeFetchWithUrl(
      guard.url.href,
      { headers: { "User-Agent": USER_AGENT, Accept: "text/html" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
      { fetchFn, policy: publicOnly },
    ));
  } catch (err) {
    if (err instanceof BlockedUrlError) return { ok: false, error: err.message };
    return { ok: false, error: "Couldn't reach the store." };
  }
  if (!res.ok) return { ok: false, error: `The store returned HTTP ${res.status}.` };
  if (!/text\/html|application\/xhtml/i.test(res.headers.get("content-type") ?? "")) {
    return { ok: false, error: "That page isn't HTML." };
  }
  const html = await readCapped(res, SNAPSHOT_MAX_BYTES);
  if (html === null) return { ok: false, error: "Preview too large" };
  return { ok: true, html, finalUrl };
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
