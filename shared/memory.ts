import type { Target } from "./agent";
import type { Brand } from "./types";

export const densities = ["compact", "comfortable", "spacious"] as const;
export const layouts = ["table", "split", "board", "grid", "stack"] as const;
export const loadingStates = ["skeleton", "spinner", "progress"] as const;

export type DesignRule =
  | { key: "density"; value: (typeof densities)[number] }
  | { key: "layout"; value: (typeof layouts)[number] }
  | { key: "loadingState"; value: (typeof loadingStates)[number] }
  | { key: "rowHeight"; value: number }
  | {
      key: "spacing" | "bodyFont" | "headingFont" | "primaryColor" | "primaryAction";
      value: string;
    };

export const ruleLabels = {
  density: "Density",
  rowHeight: "Row height (px)",
  layout: "Layout",
  spacing: "Spacing token",
  bodyFont: "Body font",
  headingFont: "Heading font",
  primaryColor: "Primary color",
  primaryAction: "Primary action",
  loadingState: "Loading state",
} satisfies Record<DesignRule["key"], string>;

export type RuleReferences = { tokens: string[]; components: string[] };

export function ruleChoices(key: DesignRule["key"], refs: RuleReferences): readonly string[] {
  switch (key) {
    case "density":
      return densities;
    case "layout":
      return layouts;
    case "loadingState":
      return loadingStates;
    case "primaryAction":
      return refs.components;
    case "bodyFont":
    case "headingFont":
      return refs.tokens.filter((t) => t.startsWith("--font-") && !t.startsWith("--font-weight-"));
    case "primaryColor":
      return refs.tokens.filter((t) => t.startsWith("--color-"));
    case "spacing":
      return refs.tokens.filter((t) => /^--spacing(-|$)/.test(t));
    case "rowHeight":
      return [];
  }
}

export const activeRule = "active";
export const staleRule = "stale";

export type Preference = {
  id: string;
  rule: DesignRule;
  pageId: string | null;
  source: (Target & { name: string }) | null;
  origin: "member" | "design-dna";
  reason?: string;
};

export type SavedPreference = Preference & {
  status: typeof activeRule | typeof staleRule;
  staleReason?: string;
};

export type MemorySnapshot = {
  version: 1;
  revision: number;
  preferences: SavedPreference[];
};

export type SavePreference = Omit<Preference, "id" | "source"> & {
  action: "save";
  id?: string;
  source: Target | null;
};
export type MemoryChange = { version: 1; revision: number } & (
  | SavePreference
  | { action: "forget"; id: string }
);

export function effectivePreferences(snapshot: MemorySnapshot, pageId: string): SavedPreference[] {
  const active = snapshot.preferences.filter((p) => p.status === activeRule);

  const local = active.filter((p) => p.pageId === pageId);
  const overrides = new Set(local.map((p) => p.rule.key));

  return [...active.filter((p) => p.pageId === null && !overrides.has(p.rule.key)), ...local];
}

export type MemoryQuery = { pageId: string; targets: Target[]; message: string };

export type CatalogEntry = {
  tag: string;
  props?: string[];
  slot?: boolean;
  usage?: string;
};

export type ApprovedExample = Target & {
  name: string;
  page: string;
  width: number;
  approvedAt: number;
  reason: string;
  source: string;
  truncated: boolean;
};

export type DesignMemory = {
  preferences: SavedPreference[];
  brand: Brand;
  library: { name: string; brand?: Brand } | null;
  catalog: CatalogEntry[];
  omitted: number;
  examples: ApprovedExample[];
};

export type MemoryPreview = MemorySnapshot & {
  context: DesignMemory;
  definitions: string[];
  references: RuleReferences;
};
