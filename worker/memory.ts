import type { Target } from "../shared/agent";
import { sameRule, topic, type Evidence } from "../shared/design-dna";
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
  designRevision: number;
  screenshots: Set<string>;
  approved: (node: CanvasNode) => boolean;
};

export function ruleReferences(design: DesignSystem): RuleReferences {
  return {
    tokens: tokenNames(design.tokens.replace(/\/\*[\s\S]*?\*\//g, "")).map((token) => "--" + token),
    components: design.components.map((c) => c.tag),
  };
}

/** The frame a rule cites, while it is still at the cited revision. */
function currentFrame({ id, rev }: Target, file: MemoryFile): CanvasNode | undefined {
  const node = file.frame(id);

  if (node?.kind === "frame" && node.rev === rev) return node;
}

function staleReason(choice: Preference | SavePreference, file: MemoryFile): string | undefined {
  const { pageId, source, rule } = choice;

  if (pageId !== null && !file.pages.some((p) => p.id === pageId)) return "Page removed";

  if (source && !currentFrame(source, file)) return "Source frame changed or removed";

  if (
    typeof rule.value === "string" &&
    rule.key !== "accentColor" &&
    !ruleChoices(rule.key, file.references).includes(rule.value)
  )
    return rule.key === "primaryAction" ? "Component missing" : "Token missing";

  if (choice.evidence) return staleEvidence(choice.evidence, file);
}

function staleEvidence(evidence: Evidence, file: MemoryFile): string | undefined {
  if (evidence.kind === "screenshot" && !file.screenshots.has(evidence.id))
    return "Screenshot removed";

  if (evidence.kind === "system" && evidence.revision !== file.designRevision)
    return "Design system changed";

  if ("frames" in evidence) {
    for (const frame of evidence.frames) {
      const node = currentFrame(frame, file);

      if (!node) return "Evidence changed or removed";

      if (evidence.kind === "approved" && !file.approved(node)) return "Approval no longer current";
    }
  }
}

type StoredMemory = Pick<MemorySnapshot, "version" | "declined"> & { preferences: Preference[] };

export function storedMemory(stored: string | null): StoredMemory {
  const saved: StoredMemory = stored ? JSON.parse(stored) : { version: 1, preferences: [] };

  if (saved.version !== 1) throw new Error("Unsupported memory version.");

  return saved;
}

export function readMemory(
  revision: number,
  saved: StoredMemory,
  file: MemoryFile,
): MemorySnapshot {
  return {
    version: saved.version,
    declined: saved.declined,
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

  if (change.action === "forget" || change.action === "save") {
    return changePreference({ version: 1, preferences, declined: snapshot.declined }, change, file);
  }

  const declined = (snapshot.declined ?? []).filter((rule) => !sameRule(rule, change.rule));

  if (change.action === "decline") declined.push(change.rule);

  if (declined.length > 64) throw new Error("Restore a declined suggestion before declining more.");

  return { version: 1, preferences, declined };
}

type PreferenceChange = Extract<MemoryChange, { action: "save" | "forget" }>;

function changePreference(saved: StoredMemory, change: PreferenceChange, file: MemoryFile) {
  const { preferences } = saved;
  const index = preferences.findIndex((p) => p.id === change.id);

  if (change.id && index < 0) return null;

  if (change.action === "forget") {
    preferences.splice(index, 1);
  } else {
    if (staleReason(change, file)) return null;

    if (
      preferences.some(
        (p) =>
          p.id !== change.id && p.pageId === change.pageId && topic(p.rule) === topic(change.rule),
      )
    )
      throw new Error("A rule already exists for this scope. Edit it instead.");

    const choice = preference(change, file);

    if (index >= 0) preferences[index] = choice;
    else preferences.push(choice);
  }

  if (preferences.length > 32) throw new Error("Forget a preference before saving more than 32.");

  return saved;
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
    evidence: change.evidence,
    source: node ? { id: node.id, rev: node.rev, name: node.name } : null,
  };
}
