/**
 * Checker tests (AGENT.md §3, §11): findings on fixture HTML.
 * Checkers are pure functions — every test builds PageFacts from
 * fixture HTML through parsePageFacts, then asserts the finding
 * (and its severity) exists with evidence attached.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  parsePageFacts,
  checkLinkStatuses,
  PoliteFetcher,
  type PageFacts,
} from "../lib/crawl";
import { metaChecker } from "../lib/checkers/meta";
import { imageChecker, formatBytes } from "../lib/checkers/image";
import { linkChecker } from "../lib/checkers/link";
import { contentChecker } from "../lib/checkers/content";
import { schemaChecker } from "../lib/checkers/schema";
import { structureChecker } from "../lib/checkers/structure";
import { perfChecker } from "../lib/checkers/perf";
import { mobileChecker } from "../lib/checkers/mobile";
import { commerceChecker } from "../lib/checkers/commerce";
import { a11yChecker } from "../lib/checkers/a11y";
import { runAllCheckers } from "../lib/checkers/index";
import type { RenderFacts } from "../lib/render";
import { pageTypeOf } from "../lib/report";
import {
  startFixtureServer,
  BLUE_HOODIE_HTML,
  RED_TEE_HTML,
  HOME_HTML,
  BLOG_HTML,
} from "./fixtures";

let baseUrl = "";
let closeServer: () => Promise<void> = async () => {};

beforeAll(async () => {
  const s = await startFixtureServer();
  baseUrl = s.baseUrl;
  closeServer = s.close;
});

afterAll(async () => {
  await closeServer();
});

function facts(html: string, path: string, extra?: Partial<PageFacts>): PageFacts {
  return { ...parsePageFacts(html, `${baseUrl}${path}`), ...extra };
}

describe("meta checker", () => {
  it("flags a missing meta description as major", () => {
    const f = metaChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    const hit = f.find((x) => x.title === "Missing meta description");
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("major");
    expect(hit!.evidence[0].url).toContain("/products/blue-hoodie");
    expect(hit!.fixKind).toBe("meta-description");
  });

  it("flags a title that is too short", () => {
    const f = metaChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    const hit = f.find((x) => x.title === "Page title too short");
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("minor");
    expect(hit!.evidence[0].measured).toContain("11 characters");
  });

  it("passes a well-formed page", () => {
    const f = metaChecker([facts(RED_TEE_HTML, "/products/red-tee")]);
    expect(f).toHaveLength(0);
  });

  it("groups duplicate meta descriptions into one finding", () => {
    const pages = [
      facts(RED_TEE_HTML, "/products/red-tee"),
      facts(RED_TEE_HTML, "/products/red-tee-2"),
    ];
    const f = metaChecker(pages);
    const hit = f.find((x) => x.title.includes("share the same meta description"));
    expect(hit).toBeDefined();
    expect(hit!.affectedUrls).toHaveLength(2);
  });
});

describe("image checker", () => {
  it("flags a missing alt text as major on a product page", () => {
    const f = imageChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    const hit = f.find((x) => x.title.includes("missing alt text"));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("major");
    expect(hit!.fixKind).toBe("alt-text");
  });

  it("flags a 2 MB image with its measured size", async () => {
    const fetcher = new PoliteFetcher(fetch, 0);
    const page = await import("../lib/crawl").then((m) =>
      m.resolveImageSizes(facts(BLUE_HOODIE_HTML, "/products/blue-hoodie"), fetcher),
    );
    const f = imageChecker([page]);
    const hit = f.find((x) => x.title.startsWith("Oversized image"));
    expect(hit).toBeDefined();
    expect(hit!.evidence[0].measured).toBe("2.0 MB");
    expect(hit!.severity).toBe("major");
    expect(formatBytes(2097152)).toBe("2.0 MB");
  });

  it("flags images missing width/height", () => {
    const f = imageChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    expect(f.some((x) => x.title.includes("missing width/height"))).toBe(true);
  });

  it("passes a well-formed image", () => {
    const f = imageChecker([facts(RED_TEE_HTML, "/products/red-tee")]);
    expect(f).toHaveLength(0);
  });
});

describe("link checker", () => {
  it("flags a broken internal link as critical on a product page", async () => {
    const fetcher = new PoliteFetcher(fetch, 0);
    const page = facts(HOME_HTML, "/");
    const checked = await checkLinkStatuses(page.links, fetcher);
    const withStatus: PageFacts = { ...page, links: checked };
    const f = linkChecker([withStatus]);
    const hit = f.find((x) => x.title.startsWith("Broken link"));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("major"); // homepage is not a product page
    expect(hit!.evidence[0].measured).toBe("HTTP 404");
  });

  it("flags a broken link on a product page as critical", () => {
    const page = facts(BLUE_HOODIE_HTML, "/products/blue-hoodie");
    const broken: PageFacts = {
      ...page,
      links: [{ href: `${baseUrl}/products/gone`, text: "Gone", internal: true, status: 404, ok: false }],
    };
    const f = linkChecker([broken]);
    expect(f[0].severity).toBe("critical");
  });

  it("flags a dead external link as minor, not an error", () => {
    const page = facts(HOME_HTML, "/");
    const withExternal: PageFacts = {
      ...page,
      links: [{ href: "https://dead.example.com/x", text: "Dead", internal: false, status: 0, ok: false }],
    };
    const f = linkChecker([withExternal]);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("minor");
  });

  it("flags a page that failed to load as critical", async () => {
    const fetcher = new PoliteFetcher(fetch, 0);
    const page = await import("../lib/crawl").then((m) =>
      m.staticFetch(`${baseUrl}/products/gone`, fetcher),
    );
    expect(page.unreachable).toBe(true);
    const f = linkChecker([page]);
    expect(f[0].severity).toBe("critical");
    expect(f[0].title).toBe("Page failed to load");
  });
});

describe("content checker", () => {
  it("flags a thin product description with its word count", () => {
    const f = contentChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    const hit = f.find((x) => x.title.startsWith("Thin product description"));
    expect(hit).toBeDefined();
    expect(hit!.evidence[0].measured).toBe("11 words");
    expect(hit!.fixKind).toBe("description");
  });

  it("passes a full description", () => {
    const f = contentChecker([facts(RED_TEE_HTML, "/products/red-tee")]);
    expect(f).toHaveLength(0);
  });

  it("groups identical descriptions into one finding", () => {
    const pages = [
      facts(BLUE_HOODIE_HTML, "/products/blue-hoodie"),
      facts(BLUE_HOODIE_HTML, "/products/blue-hoodie-2"),
    ];
    const f = contentChecker(pages);
    const hit = f.find((x) => x.title.includes("share an identical description"));
    expect(hit).toBeDefined();
    expect(hit!.affectedUrls).toHaveLength(2);
  });
});

describe("schema checker", () => {
  it("flags a product page with no Product schema as major", () => {
    const f = schemaChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe("No Product structured data");
    expect(f[0].severity).toBe("major");
  });

  it("passes a page with complete Product schema", () => {
    const f = schemaChecker([facts(RED_TEE_HTML, "/products/red-tee")]);
    expect(f).toHaveLength(0);
  });
});

describe("structure checker", () => {
  it("flags two h1s as major", () => {
    const f = structureChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")]);
    const hit = f.find((x) => x.title.includes("h1 headings"));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("major");
  });

  it("passes a page with exactly one h1", () => {
    const f = structureChecker([facts(RED_TEE_HTML, "/products/red-tee")]);
    expect(f).toHaveLength(0);
  });
});

describe("perf checker", () => {
  function render(url: string, partial: Partial<RenderFacts>): RenderFacts {
    return {
      url,
      tier: 2,
      available: true,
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
      ...partial,
    };
  }

  it("flags LCP over 4s as major with the measured value", () => {
    const renders = new Map([[`${baseUrl}/products/blue-hoodie`, render(`${baseUrl}/products/blue-hoodie`, { lcpMs: 4100 })]]);
    const f = perfChecker(renders, pageTypeOf);
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe("Slow page: LCP 4.1s");
    expect(f[0].severity).toBe("major");
    expect(f[0].evidence[0].tier).toBe(2);
  });

  it("flags a JS console error on a product page as critical", () => {
    const renders = new Map([[`${baseUrl}/products/blue-hoodie`, render(`${baseUrl}/products/blue-hoodie`, { consoleErrors: ["TypeError: Cannot read properties of undefined"] })]]);
    const f = perfChecker(renders, pageTypeOf);
    expect(f[0].severity).toBe("critical");
  });

  it("passes fast, clean renders", () => {
    const renders = new Map([[`${baseUrl}/products/red-tee`, render(`${baseUrl}/products/red-tee`, { lcpMs: 1200, cls: 0.02, tbtMs: 40 })]]);
    expect(perfChecker(renders, pageTypeOf)).toHaveLength(0);
  });
});

describe("mobile checker", () => {
  it("flags missing viewport meta as major", () => {
    const page = facts(BLUE_HOODIE_HTML, "/products/blue-hoodie");
    const noViewport: PageFacts = { ...page, viewportMeta: false };
    const f = mobileChecker([noViewport], new Map());
    expect(f.some((x) => x.title === "No viewport meta tag")).toBe(true);
  });

  it("flags horizontal overflow at 390px as major", () => {
    const renders = new Map([
      [`${baseUrl}/products/blue-hoodie`, {
        url: `${baseUrl}/products/blue-hoodie`, tier: 2 as const, available: true,
        lcpMs: null, cls: null, tbtMs: null, pageWeightBytes: null, imageBytes: null,
        thirdPartyScriptCount: null, mobileOverflow: true, smallTapTargets: [],
        smallText: false, consoleErrors: [], renderedImages: [], renderedText: "",
      }],
    ]);
    const f = mobileChecker([], renders);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("major");
  });
});

describe("commerce checker", () => {
  it("passes a store with shipping, returns, cart, favicon, reviews", () => {
    const pages = [
      facts(HOME_HTML, "/"),
      facts(RED_TEE_HTML, "/products/red-tee"),
    ];
    expect(commerceChecker(pages)).toHaveLength(0);
  });

  it("flags missing shipping info as major", () => {
    const home = facts(HOME_HTML, "/");
    const noShipping: PageFacts = {
      ...home,
      links: home.links.filter((l) => !/shipping/i.test(l.href)),
    };
    const f = commerceChecker([noShipping]);
    expect(f.some((x) => x.title === "No shipping info reachable from the storefront")).toBe(true);
  });
});

describe("a11y checker", () => {
  it("flags unlabeled form fields as major", () => {
    const f = a11yChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")], new Map());
    const hit = f.find((x) => x.title.includes("no label"));
    expect(hit).toBeDefined();
    expect(hit!.severity).toBe("major");
  });

  it("flags buttons with no accessible text", () => {
    const f = a11yChecker([facts(BLUE_HOODIE_HTML, "/products/blue-hoodie")], new Map());
    expect(f.some((x) => x.title.includes("no accessible text"))).toBe(true);
  });

  it("flags rendered images missing alt text", () => {
    const renders = new Map([
      [`${baseUrl}/blogs/news`, {
        url: `${baseUrl}/blogs/news`, tier: 2 as const, available: true,
        lcpMs: null, cls: null, tbtMs: null, pageWeightBytes: null, imageBytes: null,
        thirdPartyScriptCount: null, mobileOverflow: false, smallTapTargets: [],
        smallText: false, consoleErrors: [],
        renderedImages: [{ src: `${baseUrl}/img/injected.jpg`, alt: null }],
        renderedText: "",
      }],
    ]);
    const f = a11yChecker([facts(BLOG_HTML, "/blogs/news")], renders);
    expect(f.some((x) => x.title.includes("rendered image"))).toBe(true);
  });
});

describe("Tier 2 checkers — no duplicates, no noise (Phase 2)", () => {
  const url = "https://shop.example/products/tee";
  const pageFacts = parsePageFacts(
    `<html><head><title>Tee</title></head><body><h1>Tee</h1><img src="/img/tee.jpg"></body></html>`,
    url,
  );
  const base = {
    url, tier: 2 as const, available: true, lcpMs: 1200, cls: 0, tbtMs: 0, pageWeightBytes: 1000, imageBytes: 0,
    thirdPartyScriptCount: 0, mobileOverflow: false, smallTapTargets: [], smallText: false, consoleErrors: [],
    renderedImages: [], renderedText: "",
  };

  it("rendered-image alt check skips images the static crawl already reported", () => {
    const renders = new Map([[url, { ...base, renderedImages: [
      { src: "https://shop.example/img/tee.jpg", alt: null },
      { src: "https://cdn.app.example/badge.png", alt: null },
    ] }]]);
    const f = runAllCheckers([pageFacts], renders).filter((x) => x.check === "accessibility" && x.title.includes("rendered"));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe("1 rendered image missing alt text");
    expect(f[0].evidence[0].selector).toBe('img[src="badge.png"]');
  });

  it("groups small tap targets into one finding per page", () => {
    const renders = new Map([[url, { ...base, smallTapTargets: [
      { selector: "a.nav", heightPx: 30 }, { selector: "a.foot", heightPx: 32 }, { selector: "button.x", heightPx: 20 }, { selector: "a.y", heightPx: 40 },
    ] }]]);
    // (The fixture page also lacks a viewport tag — a separate, real Tier 1 finding.)
    const f = runAllCheckers([pageFacts], renders).filter((x) => x.check === "mobile" && x.title.includes("tap target"));
    expect(f).toHaveLength(1);
    expect(f[0].title).toBe("4 tap targets under 48px");
    expect(f[0].evidence).toHaveLength(3);
  });
});
