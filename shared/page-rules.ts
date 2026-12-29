import { foundations } from "./design-system";
import type { CatalogEntry, DesignRule, MemoryPreview, Preference } from "./memory";
import type { Page } from "./types";

export type PageRules = {
  version: 1;
  revision: number;
  page: Pick<Page, "name" | "description">;
  brand: Pick<MemoryPreview["context"]["brand"], "name" | "guidelines" | "voice">;
  rules: Array<
    DesignRule &
      Pick<Preference, "origin" | "reason"> & {
        scope: "page" | "file";
        source: { name: string; revision: number } | null;
        unit?: "px";
      }
  >;
  tokens: Record<string, Record<string, string>>;
  components: CatalogEntry[];
};

/** Export the same page defaults the agent saw, without design sources or conversation data. */
export function pageRules(page: PageRules["page"], preview: MemoryPreview, css: string): PageRules {
  const { preferences, brand, catalog } = preview.context;

  const rules = scopedRules(preferences);
  const names = new Set(rules.map(({ value }) => String(value)));

  return {
    version: preview.version,
    revision: preview.revision,
    page: { name: page.name, description: page.description },
    brand: { name: brand.name, guidelines: brand.guidelines, voice: brand.voice },
    rules,
    tokens: referencedTokens(css, names),
    components: catalog.filter(({ tag }) => names.has(tag)),
  };
}

function referencedTokens(css: string, references: Set<string>) {
  const { tokens } = foundations(css);
  const declarations = new Map(tokens.map((token) => [token.name, token.values]));
  const included = new Map<string, Record<string, string>>();
  // Grows during the loop, so tokens behind var() aliases are included too.
  const names = new Set(references);

  for (const name of names) {
    const values = declarations.get(name);

    if (!values) continue;

    included.set(name, values);

    for (const value of Object.values(values)) {
      for (const match of value.matchAll(/var\(\s*(--[\w-]+)/g)) names.add(match[1]!);
    }
  }

  return Object.fromEntries(included);
}

export function scopedRules(preferences: Preference[]): PageRules["rules"] {
  return preferences.map<PageRules["rules"][number]>(
    ({ rule, pageId, reason, origin, source }) => ({
      ...rule,
      ...(typeof rule.value === "number" && { unit: "px" }),
      scope: pageId === null ? "file" : "page",
      reason,
      origin,
      source: source && { name: source.name, revision: source.rev },
    }),
  );
}
