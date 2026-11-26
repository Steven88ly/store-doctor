/**
 * Runs every checker over the crawled facts. Checkers are pure
 * functions — the same input always produces the same findings,
 * which is what makes the audit testable and the report honest.
 */

import type { PageFacts } from "../crawl";
import type { RenderFacts } from "../render";
import { pageTypeOf, type Finding } from "../report";
import { metaChecker } from "./meta";
import { imageChecker } from "./image";
import { linkChecker } from "./link";
import { contentChecker } from "./content";
import { schemaChecker } from "./schema";
import { structureChecker } from "./structure";
import { perfChecker } from "./perf";
import { mobileChecker } from "./mobile";
import { commerceChecker } from "./commerce";
import { a11yChecker } from "./a11y";

export function runAllCheckers(
  pages: PageFacts[],
  renders: Map<string, RenderFacts>,
): Finding[] {
  return [
    ...metaChecker(pages),
    ...imageChecker(pages),
    ...linkChecker(pages),
    ...contentChecker(pages),
    ...schemaChecker(pages),
    ...structureChecker(pages),
    ...perfChecker(renders, pageTypeOf),
    ...mobileChecker(pages, renders),
    ...commerceChecker(pages),
    ...a11yChecker(pages, renders),
  ];
}
