import type { CanvasNode } from "../shared/types";

/** One row of the active page's outline in the pages popover: a section and what it holds, or one design. */
export type OutlineItem =
  | { kind: "section"; node: CanvasNode; /** Designs inside it, at any depth. */ count: number; open: boolean; children: OutlineItem[] }
  | { kind: "design"; node: CanvasNode; selected: boolean };

/** Index one immutable page snapshot. Counts include descendants of closed sections. */
function indexPageOutline(nodes: readonly CanvasNode[]) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const index = new Map(nodes.map((n, i) => [n.id, n.order ?? i]));
  const kids = new Map<string | null, CanvasNode[]>();
  for (const n of nodes) {
    // A node whose section is gone (or hidden) sits at the top level, as the layout places it.
    const parent = n.parentId && byId.has(n.parentId) ? n.parentId : null;
    (kids.get(parent) ?? kids.set(parent, []).get(parent)!).push(n);
  }
  const counts = new Map<string, number>();
  const count = (id: string): number => {
    let total = 0;
    for (const child of kids.get(id) ?? []) total += child.kind === "section" ? count(child.id) : 1;
    counts.set(id, total);
    return total;
  };
  const sorted = new Set<string | null>();
  const children = (id: string | null) => {
    const list = kids.get(id);
    if (!list) return [];
    if (!sorted.has(id)) {
      list.sort((a, b) => index.get(a.id)! - index.get(b.id)! || a.id.localeCompare(b.id));
      sorted.add(id);
    }
    return list;
  };
  for (const node of children(null)) if (node.kind === "section") count(node.id);
  return { children, counts, byId };
}

const outlines = new WeakMap<readonly CanvasNode[], ReturnType<typeof indexPageOutline>>();

/**
 * The active page's sections as a tree, in canvas order. A section is open when the viewer opened it, or,
 * until they toggle it, when it holds the selection. With no selection the first section opens, so the popover
 * always shows some screens. Only open sections list their contents. `nodes` is the page as this viewer sees it.
 */
export function pageOutline(nodes: readonly CanvasNode[], { selection, toggled }: { selection: readonly string[]; toggled: ReadonlyMap<string, boolean> }): OutlineItem[] {
  let tree = outlines.get(nodes);
  if (!tree) outlines.set(nodes, tree = indexPageOutline(nodes));
  const { children, counts, byId } = tree;
  const selected = new Set(selection);
  const holdsSelection = new Set<string>();
  for (const id of selected) {
    let parent = byId.get(id)?.parentId;
    while (parent && byId.has(parent) && !holdsSelection.has(parent)) {
      holdsSelection.add(parent);
      parent = byId.get(parent)!.parentId;
    }
  }
  const firstSection = holdsSelection.size ? undefined : children(null).find((n) => n.kind === "section")?.id;

  // Closed sections use the stored count and allocate no hidden rows.
  const build = (parent: string | null): OutlineItem[] => children(parent).map((node) => {
    if (node.kind !== "section") return { kind: "design", node, selected: selected.has(node.id) };
    const open = toggled.get(node.id) ?? (holdsSelection.has(node.id) || node.id === firstSection);
    return { kind: "section", node, count: counts.get(node.id)!, open, children: open ? build(node.id) : [] };
  });
  return build(null);
}
