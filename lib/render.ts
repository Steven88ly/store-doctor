/**
 * Tier 2 — headless render (AGENT.md §2). Playwright (Chromium)
 * loads a page the way a visitor's browser does and measures what
 * static HTML cannot: real performance timings, mobile overflow,
 * tap targets, console errors, and what actually renders.
 *
 * Degrades gracefully by design: if Playwright or Chromium is not
 * available (not installed, launch fails), renderPage returns a
 * clearly-labelled "render unavailable" result and the audit
 * continues on Tier 1 facts alone — it never crashes the audit.
 * Playwright is dynamically imported so `next build` never has to
 * bundle it. The Playwright objects below are typed with the
 * minimal interfaces this file actually uses, so the dynamic import
 * stays honest without pulling in Playwright's full types.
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
  /** Total transferred bytes for the page. */
  pageWeightBytes: number | null;
  imageBytes: number | null;
  thirdPartyScriptCount: number | null;
  mobileOverflow: boolean;
  smallTapTargets: { selector: string; heightPx: number }[];
  smallText: boolean;
  consoleErrors: string[];
  renderedImages: { src: string; alt: string | null }[];
  renderedText: string;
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
  /** Capture screenshots (base64 data URLs). Default true. */
  screenshots?: boolean;
  /** Navigation timeout, ms. Default 30s. */
  timeoutMs?: number;
}

const MOBILE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1440, height: 900 };

/**
 * Chromium flags. The sandbox stays ON: the render executes the
 * store's JavaScript, and --no-sandbox would turn any Chromium bug
 * into code execution on our server. Containers that genuinely can't
 * sandbox opt out explicitly with PLAYWRIGHT_NO_SANDBOX=1.
 */
export function renderLaunchArgs(): string[] {
  return process.env.PLAYWRIGHT_NO_SANDBOX === "1" ? ["--no-sandbox"] : [];
}

/** Service workers could fetch outside page-level routing — block them. */
export const RENDER_CONTEXT_OPTIONS = { serviceWorkers: "block" as const };

/**
 * Every request the rendered page makes (subresources, fetch/XHR,
 * redirects) is checked like the crawler's: the audited store's origin
 * or a public URL. data:/blob: stay local to the page. Hostname-level
 * only — a public name resolving privately is the documented residual.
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

/* Minimal Playwright shapes used by this file. */
interface PWPage {
  goto: (url: string, opts: unknown) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  evaluate: <T>(fn: () => T) => Promise<T>;
  screenshot: (opts: unknown) => Promise<Buffer>;
  close: () => Promise<void>;
  on: (event: string, fn: (...args: never[]) => void) => void;
}
interface PWRoute {
  request: () => { url: () => string };
  continue: () => Promise<void>;
  abort: () => Promise<void>;
}
interface PWContext {
  newPage: () => Promise<PWPage>;
  close: () => Promise<void>;
  route: (pattern: string, handler: (route: PWRoute) => Promise<void>) => Promise<void>;
  routeWebSocket?: (pattern: RegExp, handler: (ws: { close: () => Promise<void> }) => void) => Promise<void>;
}
interface PWBrowser {
  newContext: (opts: unknown) => Promise<PWContext>;
  close: () => Promise<void>;
}
interface PWChromium {
  launch: (opts: { args?: string[] }) => Promise<PWBrowser>;
}

async function loadChromium(): Promise<PWChromium | null> {
  try {
    const mod = (await import("playwright")) as unknown as {
      chromium: PWChromium;
    };
    return mod.chromium;
  } catch {
    return null;
  }
}

interface PageMetrics {
  lcpMs: number | null;
  cls: number;
  tbtMs: number;
  overflow: boolean;
  images: { src: string; alt: string | null }[];
  smallTargets: { selector: string; heightPx: number }[];
  smallText: boolean;
  text: string;
}

function metricsScript(): PageMetrics {
  const lcpEntries = performance.getEntriesByType(
    "largest-contentful-paint",
  ) as PerformanceEntry[];
  const lcp =
    lcpEntries.length > 0 ? lcpEntries[lcpEntries.length - 1].startTime : null;
  let cls = 0;
  for (const e of performance.getEntriesByType("layout-shift") as (PerformanceEntry & {
    hadRecentInput?: boolean;
    value?: number;
  })[]) {
    if (!e.hadRecentInput && typeof e.value === "number") cls += e.value;
  }
  let tbt = 0;
  for (const e of performance.getEntriesByType("longtask") as PerformanceEntry[]) {
    tbt += Math.max(e.duration - 50, 0);
  }
  const overflow =
    document.documentElement.scrollWidth > document.documentElement.clientWidth;
  const images = [...document.querySelectorAll("img")].map((img) => ({
    src: (img as HTMLImageElement).currentSrc || (img as HTMLImageElement).src,
    alt: img.getAttribute("alt"),
  }));
  const tagName = (el: Element) => {
    const t = el.tagName.toLowerCase();
    const clsName = (el.className as string)?.toString().split(" ")[0] ?? "";
    const id = el.id ? `#${el.id}` : "";
    return `${t}${id}${clsName ? `.${clsName}` : ""}`;
  };
  const smallTargets: { selector: string; heightPx: number }[] = [];
  document.querySelectorAll("a, button, input[type='submit']").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.height < 48) {
      smallTargets.push({ selector: tagName(el), heightPx: Math.round(r.height) });
    }
  });
  const bodySize = parseFloat(getComputedStyle(document.body).fontSize || "16");
  return {
    lcpMs: lcp !== null ? Math.round(lcp) : null,
    cls: Math.round(cls * 1000) / 1000,
    tbtMs: Math.round(tbt),
    overflow,
    images,
    smallTargets: smallTargets.slice(0, 10),
    smallText: bodySize < 12,
    text: document.body.innerText.replace(/\s+/g, " ").trim().slice(0, 5000),
  };
}

/**
 * Render one page in Chromium and measure it. Returns an
 * unavailable result (never throws) when Playwright/Chromium is
 * missing or the page fails to load.
 */
export async function renderPage(
  url: string,
  opts: RenderOptions = {},
): Promise<RenderFacts> {
  const screenshots = opts.screenshots ?? true;
  const timeoutMs = opts.timeoutMs ?? 30_000;

  const chromium = await loadChromium();
  if (!chromium) {
    return unavailableRender(
      url,
      "Playwright is not installed — Tier 2 render unavailable.",
    );
  }

  let browser: PWBrowser | null = null;
  try {
    browser = await chromium.launch({ args: renderLaunchArgs() });
    const origin = new URL(url).origin;
    // Same request policy as the crawler, on every request the page makes.
    const lockDown = async (ctx: PWContext) => {
      await ctx.route("**/*", (route) =>
        renderRequestAllowed(route.request().url(), origin) ? route.continue() : route.abort(),
      );
      // No WebSockets: they'd bypass HTTP routing.
      await ctx.routeWebSocket?.(/.*/, (ws) => void ws.close());
    };
    const consoleErrors: string[] = [];
    let pageWeightBytes = 0;
    let imageBytes = 0;
    let thirdPartyScriptCount = 0;

    const context = await browser.newContext({ viewport: DESKTOP_VIEWPORT, ...RENDER_CONTEXT_OPTIONS });
    await lockDown(context);
    const page = await context.newPage();
    page.on("console", (msg: { type: () => string; text: () => string }) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300));
    });
    page.on("pageerror", (err: Error) =>
      consoleErrors.push(String(err).slice(0, 300)),
    );
    page.on(
      "response",
      (res: {
        request: () => { resourceType: () => string; url: () => string };
        headers: () => Record<string, string>;
      }) => {
        const len = parseInt(res.headers()["content-length"] ?? "0", 10) || 0;
        pageWeightBytes += len;
        const type = res.request().resourceType();
        if (type === "image") imageBytes += len;
        if (type === "script") {
          try {
            if (new URL(res.request().url()).origin !== origin) {
              thirdPartyScriptCount += 1;
            }
          } catch {
            // Ignore malformed URLs.
          }
        }
      },
    );

    await page.goto(url, { waitUntil: "networkidle", timeout: timeoutMs });
    await page.waitForTimeout(1500);

    const desktopScreenshot = screenshots
      ? `data:image/png;base64,${(await page.screenshot({ fullPage: false })).toString("base64")}`
      : undefined;

    const metrics = await page.evaluate(metricsScript);

    // Mobile pass: same page at 390px, overflow + screenshot only.
    const mobileContext = await browser.newContext({ viewport: MOBILE_VIEWPORT, ...RENDER_CONTEXT_OPTIONS });
    await lockDown(mobileContext);
    const mobilePage = await mobileContext.newPage();
    await mobilePage.goto(url, { waitUntil: "networkidle", timeout: timeoutMs });
    await mobilePage.waitForTimeout(1000);
    const mobileOverflow = await mobilePage.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    const mobileScreenshot = screenshots
      ? `data:image/png;base64,${(await mobilePage.screenshot({ fullPage: false })).toString("base64")}`
      : undefined;
    await mobileContext.close();
    await context.close();

    return {
      url,
      tier: 2,
      available: true,
      lcpMs: metrics.lcpMs,
      cls: metrics.cls,
      tbtMs: metrics.tbtMs,
      pageWeightBytes,
      imageBytes,
      thirdPartyScriptCount,
      mobileOverflow: metrics.overflow || mobileOverflow,
      smallTapTargets: metrics.smallTargets,
      smallText: metrics.smallText,
      consoleErrors: consoleErrors.slice(0, 5),
      renderedImages: metrics.images,
      renderedText: metrics.text,
      mobileScreenshot,
      desktopScreenshot,
    };
  } catch (err) {
    return unavailableRender(
      url,
      `Render failed: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`,
    );
  } finally {
    try {
      await browser?.close();
    } catch {
      // Already closed or never launched.
    }
  }
}
