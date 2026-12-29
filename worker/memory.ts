import { tokenNames, type CanvasNode, type DesignSystem, type Page } from "../shared/types";
import {
  activeRule,
  staleRule,
  ruleChoices,
  type MemoryChange,
  type MemorySnapshot,
  type Preference,
  type RuleReferences,
  type SavePreference,
} from "../shared/memory";

export type MemoryFile = {
  pages: Page[];
  frame: (id: string) => CanvasNode | undefined;
  references: RuleReferences;
};

export function ruleReferences(design: DesignSystem): RuleReferences {
  return {
    tokens: tokenNames(design.tokens.replace(/\/\*[\s\S]*?\*\//g, "")).map((token) => "--" + token),
    components: design.components.map((c) => c.tag),
  };
}

function staleReason(choice: Preference | SavePreference, file: MemoryFile): string | undefined {
  const { pageId, source, rule } = choice;

  if (pageId !== null && !file.pages.some((p) => p.id === pageId)) return "Page removed";

  if (source) {
    const node = file.frame(source.id);

    if (node?.kind !== "frame" || node.rev !== source.rev) return "Source frame changed or removed";
  }

  if (rule.key !== "rowHeight" && !ruleChoices(rule.key, file.references).includes(rule.value))
    return rule.key === "primaryAction" ? "Component missing" : "Token missing";
}

type StoredMemory = { version: 1; preferences: Preference[] };

export function readMemory(
  revision: number,
  stored: string | null,
  file: MemoryFile,
): MemorySnapshot {
  const saved: StoredMemory = stored ? JSON.parse(stored) : { version: 1, preferences: [] };

  if (saved.version !== 1) throw new Error("Unsupported memory version.");

  return {
    version: saved.version,
    revision,
    preferences: saved.preferences.map((choice) => {
      const problem = staleReason(choice, file);

      return problem
        ? { ...choice, status: staleRule, staleReason: problem }
        : { ...choice, status: activeRule };
    }),
  };
}

export function changeMemory(
  snapshot: MemorySnapshot,
  change: MemoryChange,
  file: MemoryFile,
): StoredMemory | null {
  if (change.revision !== snapshot.revision || change.version !== snapshot.version) return null;

  const preferences = snapshot.preferences.map(
    ({ status: _status, staleReason: _reason, ...choice }) => choice,
  );
  const index = preferences.findIndex((p) => p.id === change.id);

  if (change.id && index < 0) return null;

  if (change.action === "forget") {
    preferences.splice(index, 1);
  } else {
    if (staleReason(change, file)) return null;

    if (
      preferences.some(
        (p) => p.id !== change.id && p.pageId === change.pageId && p.rule.key === change.rule.key,
      )
    )
      throw new Error("A rule already exists for this scope. Edit it instead.");

    const choice = preference(change, file);

    if (index >= 0) preferences[index] = choice;
    else preferences.push(choice);
  }

  if (preferences.length > 32) throw new Error("Forget a preference before saving more than 32.");

  return { version: 1, preferences };
}

function preference(change: SavePreference, file: MemoryFile): Preference {
  const { rule, pageId, source, origin, reason } = change;
  const node = source && file.frame(source.id);

  return {
    id: change.id ?? crypto.randomUUID(),
    rule,
    pageId,
    origin,
    reason,
    source: node ? { id: node.id, rev: node.rev, name: node.name } : null,
  };
}
