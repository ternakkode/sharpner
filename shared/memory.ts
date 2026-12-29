import { topic, type Evidence, type Suggestion } from "./design-dna";
import type { Target } from "./agent";
import type { Brand } from "./types";

export const densities = ["compact", "comfortable", "spacious"] as const;
export const layouts = ["table", "split", "board", "grid", "stack"] as const;
export const loadingStates = ["skeleton", "spinner", "progress"] as const;
export const pixelRules = ["rowHeight", "gap", "cornerRadius", "textSize"] as const;
export const referenceRules = [
  "spacing",
  "radius",
  "bodyFont",
  "headingFont",
  "primaryColor",
  "primaryAction",
] as const;

export type DesignRule =
  | { key: "density"; value: (typeof densities)[number] }
  | { key: "layout"; value: (typeof layouts)[number] }
  | { key: "loadingState"; value: (typeof loadingStates)[number] }
  | { key: (typeof pixelRules)[number]; value: number }
  | { key: "accentColor"; value: string }
  | { key: (typeof referenceRules)[number]; value: string };

export const ruleLabels = {
  density: "Density",
  rowHeight: "Row height (px)",
  layout: "Layout",
  spacing: "Spacing token",
  radius: "Radius token",
  gap: "Gap (px)",
  textSize: "Text size (px)",
  cornerRadius: "Corner radius (px)",
  accentColor: "Accent color",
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
    case "radius":
      return refs.tokens.filter((t) => /^--radius(-|$)/.test(t));
    default:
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
  evidence?: Evidence;
};

export type SavedPreference = Preference & {
  status: typeof activeRule | typeof staleRule;
  staleReason?: string;
};

export type MemorySnapshot = {
  version: 1;
  revision: number;
  preferences: SavedPreference[];
  declined?: DesignRule[];
};

export type SavePreference = Omit<Preference, "id" | "source"> & {
  action: "save";
  id?: string;
  source: Target | null;
};
export type MemoryChange = { version: 1; revision: number } & (
  | SavePreference
  | { action: "forget"; id: string }
  | { action: "decline" | "restore"; rule: DesignRule }
);

export function effectivePreferences(snapshot: MemorySnapshot, pageId: string): SavedPreference[] {
  const active = snapshot.preferences.filter(
    (p) => p.status === activeRule && (p.pageId === null || p.pageId === pageId),
  );
  const explicit = new Set(active.filter((p) => p.origin === "member").map((p) => topic(p.rule)));

  const eligible = active.filter((p) => p.origin === "member" || !explicit.has(topic(p.rule)));

  const local = eligible.filter((p) => p.pageId === pageId);
  const overrides = new Set(local.map((p) => topic(p.rule)));

  return [...eligible.filter((p) => p.pageId === null && !overrides.has(topic(p.rule))), ...local];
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
  suggestions?: Suggestion[];
  context: DesignMemory;
  definitions: string[];
  references: RuleReferences;
};
