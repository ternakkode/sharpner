import { expect, it } from "vitest";
import { activeRule, type MemoryPreview, type SavedPreference } from "./memory";
import { pageRules } from "./page-rules";

it("exports scoped, typed defaults and their theme dependencies without private context", () => {
  const common = {
    id: "p",
    source: null,
    origin: "member",
    pageId: null,
    status: activeRule,
  } as const;
  const preferences: SavedPreference[] = [
    { ...common, rule: { key: "primaryColor", value: "--color-action" } },
    { ...common, id: "q", rule: { key: "primaryAction", value: "x-save" } },
    { ...common, id: "r", pageId: "issues", rule: { key: "rowHeight", value: 36 } },
  ];
  const preview: MemoryPreview = {
    version: 1,
    revision: 3,
    preferences: [
      ...preferences,
      {
        ...common,
        id: "other",
        pageId: "other",
        rule: { key: "rowHeight", value: 50 },
        reason: "private",
      },
    ],
    definitions: [],
    references: { components: [], tokens: [] },
    context: {
      preferences,
      library: null,
      brand: { name: "Atlas", guidelines: "", voice: [], logoUrl: "private" },
      catalog: [{ tag: "x-save", props: ["label"] }, { tag: "x-private" }],
      examples: [],
      omitted: 0,
    },
  };
  const page = { id: "issues", name: "Issues", sort: 1 };
  const css = `:root { --color-action: var(--ink); --ink: #123; --private: red; }
    .dark { --ink: #fff; }`;
  const result = pageRules(page, preview, css);

  expect(result.rules[2]).toMatchObject({ scope: "page", key: "rowHeight", value: 36, unit: "px" });
  expect(result.components).toEqual([{ tag: "x-save", props: ["label"] }]);
  expect(result.tokens["--ink"]).toEqual({ light: "#123", dark: "#fff" });
  expect(JSON.stringify(result)).not.toContain("private");
});
