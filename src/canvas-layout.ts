import { catalogLabels, catalogSectionIds, indexLayoutRects, layoutSnapshot, union } from "../shared/layout";
import { commentPoint } from "../shared/comments";
import { canvasNavigation } from "./canvas-navigation";
import type { Room } from "./room";
import type { CanvasNode, CommentAnchor } from "../shared/types";
import { specimenWidth } from "../shared/catalog-specimens";

/** A section's own designs: how many, the widest, and what to call them in a count. */
export type SectionContents = { count: number; width: number; noun: string };
const MIN_INDEXED_NODES = 128;

function sectionContents(frames: CanvasNode[]) {
  const contents = new Map<string, SectionContents & { kinds: Set<string> }>();
  for (const f of frames) {
    if (!f.parentId || f.kind === "section") continue;
    const c = contents.get(f.parentId) ?? contents.set(f.parentId, { count: 0, width: 0, noun: "", kinds: new Set() }).get(f.parentId)!;
    c.count++; c.width = Math.max(c.width, specimenWidth(f)); c.kinds.add(f.kind);
  }
  for (const c of contents.values()) {
    const only = c.kinds.size === 1 ? [...c.kinds][0] : null;
    c.noun = only === "frame" ? (c.count === 1 ? "screen" : "screens") : only === "component" ? (c.count === 1 ? "component" : "components") : c.count === 1 ? "design" : "designs";
  }
  return contents as Map<string, SectionContents>;
}

/**
 * A page as this viewer sees it with components hidden: no component nodes, and no section left empty by
 * their removal. Sections that were already empty stay, so an agent's placeholder still shows.
 */
export function withoutComponents(nodes: CanvasNode[]) {
  if (!nodes.some((n) => n.kind === "component")) return nodes;
  const kids = new Map<string, CanvasNode[]>();
  for (const n of nodes) if (n.parentId) (kids.get(n.parentId) ?? kids.set(n.parentId, []).get(n.parentId)!).push(n);
  const kept = new Map<string, boolean>();
  const keep = (n: CanvasNode): boolean => {
    if (n.kind === "component") return false;
    if (n.kind !== "section") return true;
    if (!kept.has(n.id)) {
      kept.set(n.id, true);
      const children = kids.get(n.id) ?? [];
      kept.set(n.id, !children.length || children.some(keep));
    }
    return kept.get(n.id)!;
  };
  return nodes.filter(keep);
}

/** True when a comment's node still exists but this viewer hides it, so its pin has nowhere to sit. */
export function anchoredToHidden(anchor: CommentAnchor, rects: ReadonlyMap<string, unknown>, room: Pick<Room, "nodes">) {
  return !!anchor.nodeId && !rects.has(anchor.nodeId) && room.nodes.has(anchor.nodeId);
}

function pageGeometry(layout: ReturnType<typeof layoutSnapshot>) {
  const { frames, rects } = layout;
  const catalogs = catalogSectionIds(frames);
  const { labels, tables, cells } = catalogLabels(frames, rects, catalogs);
  return {
    ...layout, catalogs, labels, tables, tableCells: cells, sectionContents: sectionContents(frames),
    bounds: rects.size ? union(rects.values()) : null,
    renderIndex: frames.length >= MIN_INDEXED_NODES ? indexLayoutRects(frames, rects) : null,
  };
}

type Geometry = ReturnType<typeof pageGeometry> & { sections: CanvasNode[]; nodes: CanvasNode[] };

function refreshGeometry(room: Room, nodes: CanvasNode[], hide: boolean, old?: Geometry): Geometry {
  const frames = hide ? withoutComponents(nodes) : nodes;
  const layout = layoutSnapshot(frames, (node) => room.heightOf(node), old);
  const geometry = old && old.rects === layout.rects
    ? { ...old, frames, renderIndex: old.renderIndex?.withNodes(frames) ?? null }
    : pageGeometry(layout);
  return {
    ...geometry,
    sections: frames.filter((node) => node.kind === "section"),
    nodes: frames.filter((node) => node.kind !== "section"),
  };
}

// Keep the active page and two recent pages warm across canvas remounts.
// Replacing a page snapshot invalidates both visibility modes together.
type CachedPage = { snapshot: ReturnType<Room["pageSnapshot"]>; full?: Geometry; hidden?: Geometry };
const layouts = new WeakMap<Room, Map<string, CachedPage>>();
const RECENT_PAGES = 3;
type Navigation = { navigationRects: NonNullable<Geometry["bounds"]>[]; navigation: ReturnType<typeof canvasNavigation> };

/** One active page per canvas. Camera, presence and preview loads reuse world geometry. */
export class CanvasLayout {
  private view: { rects: Geometry["rects"]; comments: number; activeCommentId: string | null; width: number; height: number; value: Navigation } | null = null;

  private recent: Map<string, CachedPage>;
  private active?: CachedPage;

  constructor(private room: Room) {
    this.recent = layouts.get(room) ?? new Map<string, CachedPage>();
    layouts.set(room, this.recent);
  }

  /** `hideComponents` drops component nodes, and sections they leave empty, from this viewer's page. */
  page(pageId: string, hideComponents = false): Geometry {
    const snapshot = this.room.pageSnapshot(pageId);
    const mode = hideComponents ? "hidden" : "full";
    if (this.active?.snapshot !== snapshot) {
      const previous = this.recent.get(pageId);
      this.active = previous?.snapshot === snapshot ? previous : {
        snapshot, [mode]: refreshGeometry(this.room, snapshot.nodes, hideComponents, previous?.[mode]),
      };
      this.recent.delete(pageId);
      this.recent.set(pageId, this.active);
      if (this.recent.size > RECENT_PAGES) this.recent.delete(this.recent.keys().next().value!);
    }
    return this.active[mode] ??= refreshGeometry(this.room, snapshot.nodes, hideComponents);
  }

  navigation(pageId: string, size: { w: number; h: number }, activeCommentId: string | null = null, hideComponents = false): Navigation {
    const geometry = this.page(pageId, hideComponents), cached = this.view;
    if (cached?.rects === geometry.rects && cached.comments === this.room.commentsRevision && cached.activeCommentId === activeCommentId &&
      cached.width === size.w && cached.height === size.h) return cached.value;
    // A cached union preserves the same bounds without rescanning every node after a resize or comment.
    const navigationRects = geometry.bounds ? [geometry.bounds] : [];
    for (const thread of this.room.comments.values()) {
      if (thread.anchor.unpinned || thread.anchor.pageId !== pageId || thread.resolvedAt !== null && thread.id !== activeCommentId) continue;
      if (anchoredToHidden(thread.anchor, geometry.rects, this.room)) continue;
      navigationRects.push({ ...commentPoint(thread.anchor, geometry.rects), w: 1, h: 1 });
    }
    const value = { navigationRects, navigation: canvasNavigation(navigationRects, size) };
    this.view = { rects: geometry.rects, comments: this.room.commentsRevision, activeCommentId, width: size.w, height: size.h, value };
    return value;
  }
}
