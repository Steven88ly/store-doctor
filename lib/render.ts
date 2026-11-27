/**
 * Tier 2 — headless render (AGENT.md §2). Chromium loads a page the
 * way a shopper's browser does and measures what static HTML can't:
 * real performance timings, layout on a phone, tap targets, console
 * errors, and what actually renders after JavaScript runs.
 *
 * Degrades gracefully: if Chromium isn't available (not installed, or
 * not allowed to launch here) every page comes back "render
 * unavailable" and the audit continues on Tier 1 facts — and says so.
 *
 * One browser per audit (openRenderer): launching Chromium is the
 * expensive part, especially serverless.
 *
 * Security (the render executes the store's JavaScript):
 *  - Chromium's sandbox stays on. The only exception is Vercel, where
 *    it can't run, and only with the explicit PLAYWRIGHT_NO_SANDBOX=1.
 *  - The browser process gets an allowlisted environment (browserEnv):
 *    no API keys or tokens, even if the browser were compromised.
 *  - Every request the page makes goes through the crawler's URL
 *    policy; service workers and WebSockets are blocked.
 */

import { crawlPolicy } from "./urlGuard";

export interface RenderFacts {
  url: string;
  tier: 2;
  available: boolean;
  unavailableReason?: string;
  /** Largest Contentful Paint, ms. Null when not measurable. */
  lcpMs: number | null;
  /** Cumulative Layout Shift. Null when not measurable. */
  cls: number | null;
  /** Total Blocking Time, ms (sum of long-task blocking time). */
  tbtMs: number | null;
  /** Total transferred bytes for the page (from Content-Length). */
  pageWeightBytes: number | null;
  imageBytes: number | null;
  thirdPartyScriptCount: number | null;
  /** Measured at 390px wide. */
  mobileOverflow: boolean;
  /** Measured on the 390px layout; inline text links are exempt (WCAG 2.5.8). */
  smallTapTargets: { selector: string; heightPx: number }[];
  smallText: boolean;
  consoleErrors: string[];
  renderedImages: { src: string; alt: string | null }[];
  renderedText: string;
  /** 390px viewport screenshot, JPEG data URL, size-capped. */
  mobileScreenshot?: string;
  desktopScreenshot?: string;
}

export function unavailableRender(url: string, reason: string): RenderFacts {
  return {
    url,
    tier: 2,
    available: false,
    unavailableReason: reason,
    lcpMs: null,
    cls: null,
    tbtMs: null,
    pageWeightBytes: null,
    imageBytes: null,
    thirdPartyScriptCount: null,
    mobileOverflow: false,
    smallTapTargets: [],
    smallText: false,
    consoleErrors: [],
    renderedImages: [],
    renderedText: "",
  };
}

export interface RenderOptions {
  /** Capture the mobile screenshot. Default true. */
  screenshots?: boolean;
  /** Navigation timeout, ms. Default 20s. */
  timeoutMs?: number;
}

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
/** Screenshots ride along in the report JSON — keep each one small. */
export const MOBILE_SCREENSHOT_MAX_BYTES = 250 * 1024;

// ------------------------------------------------------------ security

/** Legacy flag helper: the sandbox is only dropped on explicit opt-in. */
export function renderLaunchArgs(): string[] {
  return process.env.PLAYWRIGHT_NO_SANDBOX === "1" ? ["--no-sandbox"] : [];
}

export type LaunchPlan =
  | { kind: "local"; noSandbox: boolean }
  | { kind: "serverless"; noSandbox: true }
  | { kind: "unavailable"; reason: string };

/**
 * Where and how Chromium may launch. Vercel functions can't run the
 * Chromium sandbox (no user namespaces), so there the render needs
 * the explicit opt-in — otherwise it stays off rather than silently
 * running unsandboxed.
 */
export function launchPlan(env: Record<string, string | undefined>): LaunchPlan {
  const optIn = env.PLAYWRIGHT_NO_SANDBOX === "1";
  if (env.VERCEL) {
    return optIn
      ? { kind: "serverless", noSandbox: true }
      : { kind: "unavailable", reason: "PLAYWRIGHT_NO_SANDBOX=1 isn't set on this deployment" };
  }
  return { kind: "local", noSandbox: optIn };
}

/** System variables Chromium needs. Everything else (keys, tokens) is withheld. */
const BROWSER_ENV_ALLOWLIST = [
  "PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "TZ",
  "LD_LIBRARY_PATH", "FONTCONFIG_PATH", "FONTCONFIG_FILE",
  "SYSTEMROOT", "WINDIR", "LOCALAPPDATA", "USERPROFILE", "APPDATA", "PROGRAMFILES",
];

export function browserEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of BROWSER_ENV_ALLOWLIST) {
    const v = env[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/** Service workers could fetch outside page-level routing — block them. */
export const RENDER_CONTEXT_OPTIONS = { serviceWorkers: "block" as const };

/**
 * Every request the rendered page makes (subresources, fetch/XHR,
 * redirects) is checked like the crawler's: the audited store's origin
 * or a public URL. data:/blob: stay local to the page.
 */
export function renderRequestAllowed(requestUrl: string, storeOrigin: string): boolean {
  let u: URL;
  try {
    u = new URL(requestUrl);
  } catch {
    return false;
  }
  if (u.protocol === "data:" || u.protocol === "blob:") return true;
  return crawlPolicy(storeOrigin)(u);
}

// ------------------------------------------------- minimal Playwright types

interface PWRoute {
  request: () => { url: () => string };
  continue: () => Promise<void>;
  abort: () => Promise<void>;
}
interface PWPage {
  goto: (url: string, opts: unknown) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  evaluate: <T>(fn: () => T | Promise<T>) => Promise<T>;
  screenshot: (opts: unknown) => Promise<Buffer>;
  on: (event: string, fn: (...args: never[]) => void) => void;
}
interface PWContext {
  newPage: () => Promise<PWPage>;
  close: () => Promise<void>;
  route: (pattern: string, handler: (route: PWRoute) => Promise<void>) => Promise<void>;
  routeWebSocket?: (pattern: RegExp, handler: (ws: { close: () => Promise<void> }) => void) => Promise<void>;
  addInitScript: (script: () => void) => Promise<void>;
}
interface PWBrowser {
  newContext: (opts: unknown) => Promise<PWContext>;
  close: () => Promise<void>;
}
interface PWChromium {
  launch: (opts: { args?: string[]; executablePath?: string; env?: Record<string, string>; headless?: boolean; timeout?: number }) => Promise<PWBrowser>;
}

async function loadChromium(): Promise<PWChromium | null> {
  try {
    const mod = (await import("playwright-core")) as unknown as { chromium: PWChromium };
    return mod.chromium;
  } catch {
    return null;
  }
}

/** Launch Chromium per the launch plan, or explain why not. */
async function launchBrowser(): Promise<{ browser: PWBrowser } | { error: string }> {
  const plan = launchPlan(process.env);
  if (plan.kind === "unavailable") return { error: plan.reason };
  const chromium = await loadChromium();
  if (!chromium) return { error: "Playwright isn't installed" };
  const env = browserEnv(process.env);
  try {
    if (plan.kind === "serverless") {
      const sparticuz = (await import("@sparticuz/chromium")).default as unknown as {
        args: string[];
        executablePath: () => Promise<string>;
      };
      const executablePath = await sparticuz.executablePath();
      // sparticuz sets LD_LIBRARY_PATH/FONTCONFIG_PATH at import; re-read them.
      const browser = await chromium.launch({
        args: sparticuz.args,
        executablePath,
        env: browserEnv(process.env),
        headless: true,
        timeout: 30_000,
      });
      return { browser };
    }
    const browser = await chromium.launch({
      args: plan.noSandbox ? ["--no-sandbox"] : [],
      env,
      headless: true,
      timeout: 30_000,
    });
    return { browser };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: /Executable doesn't exist|install/i.test(msg) ? "Chromium isn't installed" : "Chromium failed to start" };
  }
}

let availability: Promise<boolean> | null = null;
/** True when Chromium can actually launch here (cached; used by tests). */
export function chromiumAvailable(): Promise<boolean> {
  availability ??= (async () => {
    const r = await launchBrowser();
    if ("error" in r) return false;
    await r.browser.close().catch(() => {});
    return true;
  })();
  return availability;
}

// ------------------------------------------------------------- metrics

/**
 * Runs in the page before any of its scripts. LCP, layout shifts and
 * long tasks are only delivered to a PerformanceObserver — not via
 * performance.getEntriesByType — so observers must be registered
 * early and read later.
 */
function installObservers(): void {
  const w = window as unknown as { __sd?: { lcp: number | null; cls: number; tbt: number } };
  const m = { lcp: null as number | null, cls: 0, tbt: 0 };
  w.__sd = m;
  const observe = (type: string, fn: (e: PerformanceEntry & Record<string, unknown>) => void) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach((e) => fn(e as PerformanceEntry & Record<string, unknown>))).observe({
        type,
        buffered: true,
      } as PerformanceObserverInit);
    } catch {
      // Entry type unsupported — leave the metric at its default.
    }
  };
  observe("largest-contentful-paint", (e) => {
    m.lcp = e.startTime;
  });
  observe("layout-shift", (e) => {
    if (!e.hadRecentInput && typeof e.value === "number") m.cls += e.value as number;
  });
  observe("longtask", (e) => {
    m.tbt += Math.max(e.duration - 50, 0);
  });
}

interface DesktopMetrics {
  lcpMs: number | null;
  cls: number;
  tbtMs: number;
  images: { src: string; alt: string | null }[];
  text: string;
}

function desktopMetrics(): DesktopMetrics {
  const m = (window as unknown as { __sd?: { lcp: number | null; cls: number; tbt: number } }).__sd;
  const images = [...document.querySelectorAll("img")].map((img) => ({
    src: (img as HTMLImageElement).currentSrc || (img as HTMLImageElement).src,
    alt: img.getAttribute("alt"),
  }));
  return {
    lcpMs: m && m.lcp !== null ? Math.round(m.lcp) : null,
    cls: m ? Math.round(m.cls * 1000) / 1000 : 0,
    tbtMs: m ? Math.round(m.tbt) : 0,
    images,
    text: document.body.innerText.replace(/\s+/g, " ").trim().slice(0, 5000),
  };
}

interface MobileMetrics {
  overflow: boolean;
  smallTargets: { selector: string; heightPx: number }[];
  smallText: boolean;
}

function mobileMetrics(): MobileMetrics {
  const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
  const name = (el: Element) => {
    const t = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : "";
    const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/)[0];
    return `${t}${id}${cls ? `.${cls}` : ""}`;
  };
  const smallTargets: { selector: string; heightPx: number }[] = [];
  document.querySelectorAll("a[href], button, input[type='submit'], input[type='button']").forEach((el) => {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return;
    // WCAG 2.5.8 inline exception: a link inside a sentence is sized by the text.
    if (style.display === "inline" && el.closest("p, li, td, dd, blockquote, figcaption, label")) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    if (r.height < 48) smallTargets.push({ selector: name(el), heightPx: Math.round(r.height) });
  });
  const bodySize = parseFloat(getComputedStyle(document.body).fontSize || "16");
  return { overflow, smallTargets: smallTargets.slice(0, 10), smallText: bodySize < 12 };
}

// ------------------------------------------------------------- renderer

export interface Renderer {
  render(url: string, opts?: RenderOptions): Promise<RenderFacts>;
  close(): Promise<void>;
}

/**
 * Open one browser for an audit of `storeUrl`. If Chromium can't
 * launch, the renderer still works — every render() returns an
 * unavailable result with the reason.
 */
export async function openRenderer(storeUrl: string): Promise<Renderer> {
  const origin = new URL(storeUrl).origin;
  const launched = await launchBrowser();
  if ("error" in launched) {
    const reason = launched.error;
    return {
      render: async (url) => unavailableRender(url, reason),
      close: async () => {},
    };
  }
  const browser = launched.browser;

  const newContext = async (viewport: { width: number; height: number }, extra: Record<string, unknown> = {}) => {
    const ctx = await browser.newContext({ viewport, ...RENDER_CONTEXT_OPTIONS, ...extra });
    await ctx.route("**/*", (route) =>
      renderRequestAllowed(route.request().url(), origin) ? route.continue() : route.abort(),
    );
    await ctx.routeWebSocket?.(/.*/, (ws) => void ws.close());
    await ctx.addInitScript(installObservers);
    return ctx;
  };

  return {
    async render(url, opts = {}) {
      const timeoutMs = opts.timeoutMs ?? 20_000;
      const consoleErrors: string[] = [];
      let pageWeightBytes = 0;
      let imageBytes = 0;
      let thirdPartyScriptCount = 0;
      const contexts: PWContext[] = [];
      try {
        // Desktop pass: performance, errors, what renders.
        const desktop = await newContext(DESKTOP_VIEWPORT);
        contexts.push(desktop);
        const page = await desktop.newPage();
        page.on("console", (msg: { type: () => string; text: () => string }) => {
          if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
        });
        page.on("pageerror", (err: Error) => consoleErrors.push(String(err).slice(0, 300)));
        page.on("response", (res: { request: () => { resourceType: () => string; url: () => string }; headers: () => Record<string, string> }) => {
          const len = parseInt(res.headers()["content-length"] ?? "0", 10) || 0;
          pageWeightBytes += len;
          const type = res.request().resourceType();
          if (type === "image") imageBytes += len;
          if (type === "script") {
            try {
              if (new URL(res.request().url()).origin !== origin) thirdPartyScriptCount += 1;
            } catch {
              // Ignore malformed URLs.
            }
          }
        });
        await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
        await page.waitForTimeout(1500); // let LCP settle and late scripts run
        const d = await page.evaluate(desktopMetrics);

        // Mobile pass: layout at 390px, tap targets, screenshot.
        const mobile = await newContext(MOBILE_VIEWPORT, { isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
        contexts.push(mobile);
        const mpage = await mobile.newPage();
        await mpage.goto(url, { waitUntil: "load", timeout: timeoutMs });
        await mpage.waitForTimeout(800);
        const m = await mpage.evaluate(mobileMetrics);
        let mobileScreenshot: string | undefined;
        if (opts.screenshots ?? true) {
          for (const quality of [60, 35]) {
            const buf = await mpage.screenshot({ type: "jpeg", quality, fullPage: false });
            if (buf.length <= MOBILE_SCREENSHOT_MAX_BYTES) {
              mobileScreenshot = `data:image/jpeg;base64,${buf.toString("base64")}`;
              break;
            }
          }
        }

        return {
          url,
          tier: 2,
          available: true,
          lcpMs: d.lcpMs,
          cls: d.cls,
          tbtMs: d.tbtMs,
          pageWeightBytes,
          imageBytes,
          thirdPartyScriptCount,
          mobileOverflow: m.overflow,
          smallTapTargets: m.smallTargets,
          smallText: m.smallText,
          consoleErrors: [...new Set(consoleErrors)].slice(0, 5),
          renderedImages: d.images,
          renderedText: d.text,
          mobileScreenshot,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        return unavailableRender(url, /timeout/i.test(msg) ? "the page took too long to load" : "the page failed to render");
      } finally {
        for (const c of contexts) await c.close().catch(() => {});
      }
    },
    async close() {
      await browser.close().catch(() => {});
    },
  };
}

/** One-off render (opens and closes its own browser). */
export async function renderPage(url: string, opts: RenderOptions = {}): Promise<RenderFacts> {
  const r = await openRenderer(url);
  try {
    return await r.render(url, opts);
  } finally {
    await r.close();
  }
}
