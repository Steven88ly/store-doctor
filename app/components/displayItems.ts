/**
 * Turn ranked findings into report cards. Findings the synthesizer
 * grouped (same check, same issue, different pages) collapse into one
 * card at their best-ranked member's position — "30 product pages
 * missing alt text" instead of 30 near-identical cards. Card numbers
 * (and the pins on the store preview) follow the card order.
 */

import type { Finding, Severity } from "./types";

export interface FindingGroupRef {
  key: string;
  findingIds: string[];
}

export type DisplayItem =
  | { n: number; kind: "single"; finding: Finding; severity: Severity }
  | { n: number; kind: "group"; key: string; title: string; severity: Severity; members: Finding[]; lead: Finding };

const RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };

/** "1 image missing alt text" → "Image missing alt text". */
function groupTitle(title: string): string {
  const t = title.replace(/^\d+\s+/, "");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function buildDisplayItems(findings: Finding[], groups: FindingGroupRef[] | undefined): DisplayItem[] {
  const groupOf = new Map<string, FindingGroupRef>();
  for (const g of groups ?? []) {
    if (g.findingIds.length < 2) continue;
    for (const id of g.findingIds) groupOf.set(id, g);
  }

  const items: DisplayItem[] = [];
  const placed = new Set<string>();
  for (const f of findings) {
    const g = groupOf.get(f.id);
    if (!g) {
      items.push({ n: items.length + 1, kind: "single", finding: f, severity: f.severity });
      continue;
    }
    if (placed.has(g.key)) continue;
    placed.add(g.key);
    const ids = new Set(g.findingIds);
    const members = findings.filter((m) => ids.has(m.id)); // keeps rank order
    const severity = members.reduce<Severity>((s, m) => (RANK[m.severity] < RANK[s] ? m.severity : s), "minor");
    items.push({ n: items.length + 1, kind: "group", key: g.key, title: groupTitle(f.title), severity, members, lead: f });
  }
  return items;
}

/** Finding id → card number, for pins and selection. */
export function numberByFinding(items: DisplayItem[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const item of items) {
    for (const f of item.kind === "group" ? item.members : [item.finding]) m.set(f.id, item.n);
  }
  return m;
}
