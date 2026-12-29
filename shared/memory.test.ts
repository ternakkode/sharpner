import { expect, it } from "vitest";
import {
  activeRule,
  effectivePreferences,
  ruleChoices,
  staleRule,
  type SavedPreference,
} from "./memory";

it("resolves only active page exceptions and lists references of the right kind", () => {
  const base: SavedPreference = {
    id: "1",
    status: activeRule,
    pageId: null,
    source: null,
    origin: "member",
    rule: { key: "density", value: "compact" },
  };
  const page: SavedPreference = {
    ...base,
    id: "2",
    pageId: "a",
    rule: { key: "density", value: "spacious" },
  };
  const snapshot = { version: 1 as const, revision: 2, preferences: [base, page] };

  expect(effectivePreferences(snapshot, "a")).toEqual([page]);
  expect(effectivePreferences(snapshot, "b")).toEqual([base]);
  page.status = staleRule;
  expect(effectivePreferences(snapshot, "a")).toEqual([base]);

  const refs = {
    tokens: ["--font-body", "--font-weight-bold", "--spacing-sm", "--color-ink"],
    components: ["x-button"],
  };

  expect(ruleChoices("bodyFont", refs)).toEqual(["--font-body"]);
  expect(ruleChoices("spacing", refs)).toEqual(["--spacing-sm"]);
  expect(ruleChoices("primaryColor", refs)).toEqual(["--color-ink"]);
  expect(ruleChoices("primaryAction", refs)).toEqual(["x-button"]);
});

it("keeps explicit file rules above conflicting reviewed page estimates", () => {
  const explicit: SavedPreference = {
    id: "1",
    status: activeRule,
    pageId: null,
    source: null,
    origin: "member",
    rule: { key: "primaryColor", value: "--color-primary" },
  };
  const estimate: SavedPreference = {
    ...explicit,
    id: "2",
    pageId: "a",
    origin: "design-dna",
    rule: { key: "accentColor", value: "#ff0055" },
  };

  expect(
    effectivePreferences({ version: 1, revision: 1, preferences: [explicit, estimate] }, "a"),
  ).toEqual([explicit]);
});
