import type { Target } from "./agent";
import type { DesignRule } from "./memory";

export type Evidence =
  | { kind: "system"; revision: number }
  | { kind: "approved" | "scope"; frames: Target[] }
  | { kind: "screenshot"; id: string };

export type SourceLink = { name: string; pageId?: string; nodeId?: string; fileId?: string };

export type Suggestion = {
  rule: DesignRule;
  evidence: Evidence;
  reason: string;
  links: SourceLink[];
  sample?: string;
};

export function sameRule(a: DesignRule, b: DesignRule): boolean {
  return a.key === b.key && a.value === b.value;
}

export function topic(rule: DesignRule): string {
  switch (rule.key) {
    case "gap":
      return "spacing";
    case "accentColor":
      return "primaryColor";
    case "cornerRadius":
      return "radius";
    default:
      return rule.key;
  }
}

export function densityFor(height: number): DesignRule {
  return {
    key: "density",
    value: height <= 40 ? "compact" : height <= 56 ? "comfortable" : "spacious",
  };
}
