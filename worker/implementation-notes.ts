import { approvalState, type Approval } from "../shared/approvals";
import { scopeDesign } from "../shared/component-scope";
import { flowFrames, type Flow, type FlowFrame } from "../shared/flow";
import { frameStates, type StateLink } from "../shared/frame-review";
import { effectivePreferences, type MemorySnapshot } from "../shared/memory";
import { scopedRules } from "../shared/page-rules";
import { componentTag, type CanvasNode, type DesignSystem, type Page } from "../shared/types";

export type NotesRequest = { pageId: string; targets: FlowFrame[] } | { flowRevision: number };
export type NotesFile = { id: string; name: string };
type SourceNode = CanvasNode & { source: string };
type Inputs = {
  file: NotesFile;
  pages: Page[];
  design: DesignSystem;
  designRevision: number;
  memory: MemorySnapshot;
  components: Pick<CanvasNode, "id" | "rev" | "name" | "description">[];
  flow: Flow | null;
  node: (id: string) => SourceNode | null;
  metadata: (id: string) => CanvasNode | undefined;
  approval: (id: string) => Approval | undefined;
  links: (id: string) => StateLink[];
};

export type NotesSnapshot = ReturnType<typeof snapshot>;

export function implementationNotes(input: Inputs, request: NotesRequest): NotesSnapshot | null {
  if ("targets" in request) {
    const frames = approvedFrames(input, request.targets, request.pageId);

    return frames && snapshot(input, null, frames);
  }

  const { flow } = input;

  if (flow?.revision !== request.flowRevision) return null;

  const frames = approvedFrames(input, flowFrames(flow));

  return frames && snapshot(input, flow, frames);
}

/** Null unless every target is an approved frame at its current revision, on `pageId` when given. */
function approvedFrames(input: Inputs, targets: FlowFrame[], pageId?: string) {
  // A flow names the same frame in several transitions.
  const nodes = new Map<string, SourceNode>();

  for (const { id, rev } of targets) {
    const node = nodes.get(id) ?? input.node(id);

    if (node?.kind !== "frame" || node.rev !== rev) return null;

    if (pageId !== undefined && node.pageId !== pageId) return null;

    nodes.set(id, node);
  }

  const frames = [];

  for (const node of nodes.values()) {
    const approval = input.approval(node.id);

    if (!approval) return null;

    frames.push(frameNotes(input, node, approval));
  }

  return frames;
}

function frameNotes(input: Inputs, node: SourceNode, approval: Approval) {
  const { id, name, rev, pageId, width, height, changedAt, source, parentId } = node;
  const section = parentId && input.metadata(parentId);
  const changedSinceApproval = approvalState(node, approval) === "changed";

  const states = input.links(id).map((link) => {
    const original = input.metadata(link.originalId);
    const state = input.metadata(link.frameId);

    return {
      ...link,
      name: state?.name,
      rev: state?.rev,
      stale: !state || original?.rev !== link.originalRev,
    };
  });
  const questions = [];

  if (changedSinceApproval) questions.push("Should the changes since approval be kept?");

  if (!states.some((s) => s.frameId === id)) {
    const missing = frameStates.filter(
      (state) => !states.some((s) => !s.stale && s.state === state),
    );

    if (missing.length)
      questions.push(`Which of these states need designs? ${missing.join(", ")}.`);
  }

  return {
    id,
    name,
    rev,
    pageId,
    section: section ? { name: section.name, description: section.description } : null,
    viewport: { width, height },
    approvedAt: approval.approvedAt,
    changedAt,
    changedSinceApproval,
    html: source,
    states,
    questions,
  };
}

function snapshot(input: Inputs, flow: Flow | null, frames: ReturnType<typeof frameNotes>[]) {
  const { file, memory, designRevision } = input;
  const pageIds = new Set(frames.map((f) => f.pageId));

  const pages = input.pages
    .filter((p) => pageIds.has(p.id))
    .map(({ id, name, description }) => ({
      id,
      name,
      description,
      rules: scopedRules(effectivePreferences(memory, id)),
    }));

  const actions = pages.flatMap((p) =>
    p.rules.filter((rule) => rule.key === "primaryAction").map((rule) => "<" + rule.value + ">"),
  );
  const html = [...frames.map((f) => f.html), ...actions].join("\n");
  const { tokens, components } = scopeDesign(html, input.design);
  const definitions = new Map(input.components.map((n) => [componentTag(n.name), n]));

  return {
    version: 1,
    file,
    contextRevision: memory.revision,
    designRevision,
    flow,
    pages,
    frames,
    components: components.map(({ tag, html }) => {
      const node = definitions.get(tag);

      return {
        tag,
        html,
        rev: node?.rev,
        usage: node?.description ?? (node && input.metadata(node.id)?.description),
      };
    }),
    tokens,
    keyboard: "Untested",
    checkScope:
      "Offline width checks exclude network resources and authored scripts. Long content and flow playback are untested.",
    questions: ["What should receive focus and which keyboard actions should be supported?"],
  };
}
