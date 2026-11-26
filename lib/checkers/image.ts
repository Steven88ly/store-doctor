/**
 * Image checker (AGENT.md §3): alt text present, file size
 * (>200KB flagged), format (a photographic PNG is a red flag),
 * width/height attributes present (missing = layout-shift risk).
 * Size is only judged when the server reported Content-Length —
 * an image whose size is unknown is never flagged for size.
 */

import type { PageFacts } from "../crawl";
import { makeFinding, type Finding } from "../report";

export const IMAGE_SIZE_FLAG_BYTES = 200 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function imageChecker(pages: PageFacts[]): Finding[] {
  const findings: Finding[] = [];

  for (const page of pages) {
    if (page.unreachable) continue;
    const linked = page.linkedFromHomepage;

    const missingAlt = page.images.filter((img) => img.alt === null || img.alt.trim() === "");
    if (missingAlt.length > 0) {
      findings.push(
        makeFinding({
          check: "images",
          severity: page.pageType === "product" ? "major" : "minor",
          title: `${missingAlt.length} image${missingAlt.length > 1 ? "s" : ""} missing alt text`,
          detail: `Images without alt text are invisible to screen readers and to image search. On a product page that is lost sales and lost traffic.`,
          evidence: missingAlt.slice(0, 3).map((img) => ({
            url: page.url,
            selector: `img[src="${img.src.split("/").pop() ?? img.src}"]`,
            measured: "no alt attribute",
            tier: 1 as const,
          })),
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "alt-text",
        }),
      );
    }

    const oversized = page.images.filter(
      (img) => img.sizeBytes !== null && img.sizeBytes > IMAGE_SIZE_FLAG_BYTES,
    );
    for (const img of oversized) {
      findings.push(
        makeFinding({
          check: "images",
          severity: img.sizeBytes! > 1024 * 1024 ? "major" : "minor",
          title: `Oversized image: ${formatBytes(img.sizeBytes!)}`,
          detail: `Images over ${formatBytes(IMAGE_SIZE_FLAG_BYTES)} slow the page down for every visitor. Re-encode to WebP and resize to the display size.`,
          evidence: [
            {
              url: page.url,
              selector: `img[src="${img.src.split("/").pop() ?? img.src}"]`,
              measured: formatBytes(img.sizeBytes!),
              tier: 1,
            },
          ],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "image-compress",
        }),
      );
    }

    const photoPng = page.images.filter(
      (img) => img.format === "png" && img.sizeBytes !== null && img.sizeBytes > IMAGE_SIZE_FLAG_BYTES,
    );
    for (const img of photoPng) {
      findings.push(
        makeFinding({
          check: "images",
          severity: "minor",
          title: "Photographic image served as PNG",
          detail: `PNG is the wrong format for photographs — WebP or JPEG would be a fraction of the size at the same quality.`,
          evidence: [
            {
              url: page.url,
              selector: `img[src="${img.src.split("/").pop() ?? img.src}"]`,
              measured: `PNG, ${formatBytes(img.sizeBytes!)}`,
              tier: 1,
            },
          ],
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
          fixKind: "image-compress",
        }),
      );
    }

    const noDimensions = page.images.filter(
      (img) => img.width === null || img.height === null,
    );
    if (noDimensions.length > 0) {
      findings.push(
        makeFinding({
          check: "images",
          severity: "minor",
          title: `${noDimensions.length} image${noDimensions.length > 1 ? "s" : ""} missing width/height`,
          detail: `Without width and height attributes the browser cannot reserve space, so the page jumps as images load — layout shift that hurts both visitors and search rankings.`,
          evidence: noDimensions.slice(0, 3).map((img) => ({
            url: page.url,
            selector: `img[src="${img.src.split("/").pop() ?? img.src}"]`,
            measured: "no width/height attributes",
            tier: 1 as const,
          })),
          affectedUrls: [page.url],
          pageType: page.pageType,
          linkedFromHomepage: linked,
        }),
      );
    }
  }

  return findings;
}
