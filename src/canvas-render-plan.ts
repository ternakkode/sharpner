import { rectOverlaps, type indexLayoutRects, type Rect } from "../shared/layout";
import { previewCurrent, type CanvasNode } from "../shared/types";

/** Screen position = world position * z + camera offset. */
export type Camera = { x: number; y: number; z: number };
export type ProjectedNode = { node: CanvasNode; rect: Rect; screenWidth: number; visibleArea: number };

/** Above this device-pixel width, use a DOM preview rather than the raster layer. */
export const HI_RES_MIN_PIXELS = 280;
const LIVE_FRAME_MIN_WIDTH = 360;
const LIVE_COMPONENT_MIN_WIDTH = 220;
const LIVE_WITHOUT_PREVIEW_MIN_WIDTH = 140;
/** Leave narrow glimpses of neighbouring designs on their current preview. */
const MIN_LIVE_FRACTION = 1 / 8;
const MAX_LIVE_WITH_PREVIEW = 6;
const MAX_LIVE_WITHOUT_PREVIEW = 12;
const MAX_ORIGINAL_IMAGES = 8;

type Viewport = {
  camera: Camera;
  size: { w: number; h: number };
  pixelRatio: number;
  ready: boolean;
  settled: boolean;
  /** The one design this viewer is playing. It stays mounted while panned away, so its input state survives. */
  interactionId?: string | null;
  previous: { liveIds: ReadonlySet<string>; imageIds: ReadonlySet<string> };
};

/**
 * Choose the canvas layers and expensive live content from one viewport snapshot.
 * While navigating, keep eligible content alive but never promote new iframes or originals.
 * This policy is independent of React, image loading, and source fetching.
 */
export function planCanvasRendering(
  nodes: CanvasNode[], rects: ReadonlyMap<string, Rect>, viewport: Viewport,
  index?: ReturnType<typeof indexLayoutRects> | null,
) {
  const { camera, size, pixelRatio, ready, settled, previous, interactionId } = viewport;
  const sections: ProjectedNode[] = [];
  const domFrames: ProjectedNode[] = [];
  const rasterFrames: ProjectedNode[] = [];
  const liveWithPreview: ProjectedNode[] = [];
  const liveWithoutPreview: ProjectedNode[] = [];
  const imageCandidates: ProjectedNode[] = [];
  const retainedLive = new Set<string>();
  const retainedImages = new Set<string>();
  let playingVisible = false;
  let hasLargePreview = false;

  // The default 100% camera is not the opening overview. Wait for the first fitted/restored camera.
  if (ready && size.w && size.h) {
    const view = { x: -camera.x / camera.z, y: -camera.y / camera.z, w: size.w / camera.z, h: size.h / camera.z };
    const right = view.x + view.w;
    const bottom = view.y + view.h;
    const margin = Math.max(view.w, view.h) * 0.25;
    const overscan = { left: view.x - margin, top: view.y - margin, right: right + margin, bottom: bottom + margin };
    for (const node of index?.query(overscan, interactionId) ?? nodes) {
      const rect = rects.get(node.id)!;
      const playing = node.id === interactionId && canInteract(node);
      playingVisible ||= playing;
      if (!playing && (!index || node.id === interactionId) && !rectOverlaps(rect, overscan)) continue;
      const visibleWidth = Math.max(0, Math.min(rect.x + rect.w, right) - Math.max(rect.x, view.x));
      const visibleHeight = Math.max(0, Math.min(rect.y + rect.h, bottom) - Math.max(rect.y, view.y));
      const screenWidth = rect.w * camera.z;
      const visibleArea = visibleWidth * visibleHeight * camera.z * camera.z;
      const projected = { node, rect, screenWidth, visibleArea };
      if (node.kind === "section") {
        sections.push(projected);
        continue;
      }

      rasterFrames.push(projected);
      const large = screenWidth * pixelRatio > HI_RES_MIN_PIXELS;
      if (node.kind === "image") {
        if (large && visibleArea > 0) {
          if (settled) rankCandidate(imageCandidates, projected, MAX_ORIGINAL_IMAGES);
          else if (previous.imageIds.has(node.id)) retainedImages.add(node.id);
        }
        continue;
      }

      hasLargePreview ||= large;
      if (screenWidth < LIVE_WITHOUT_PREVIEW_MIN_WIDTH || (!settled && !previous.liveIds.has(node.id))) continue;
      if (visibleArea <= 0 || (node.kind !== "frame" && node.kind !== "component" && node.kind !== "tokens")) continue;
      // An outdated preview (after a source change) is as unusable as a missing one.
      const hasPreview = previewCurrent(node);
      if (hasPreview && !canRenderPreviewLive(projected, viewport)) continue;
      if (!settled) retainedLive.add(node.id);
      else if (hasPreview) rankCandidate(liveWithPreview, projected, MAX_LIVE_WITH_PREVIEW);
      else rankCandidate(liveWithoutPreview, projected, MAX_LIVE_WITHOUT_PREVIEW);
    }
  }

  // Paint outer sections first so nested ones remain visible.
  sections.sort((a, b) => b.rect.w * b.rect.h - a.rect.w * a.rect.h);
  const liveIds = settled
    ? new Set([...liveWithPreview, ...liveWithoutPreview].map(({ node }) => node.id))
    : keepEligible(previous.liveIds, retainedLive);
  const imageIds = settled
    ? new Set(imageCandidates.map(({ node }) => node.id))
    : keepEligible(previous.imageIds, retainedImages);
  // Playback needs the source, so it counts as live; other live previews keep their budget.
  if (playingVisible) liveIds.add(interactionId!);

  // The overview can use the projected list directly when nothing needs a DOM preview.
  if (hasLargePreview || liveIds.size || imageIds.size) {
    let rasterCount = 0;
    for (const projected of rasterFrames) {
      const { node, screenWidth } = projected;
      const useDom = node.kind === "image"
        ? imageIds.has(node.id)
        : liveIds.has(node.id) || screenWidth * pixelRatio > HI_RES_MIN_PIXELS;
      if (useDom) domFrames.push(projected);
      else rasterFrames[rasterCount++] = projected;
    }
    rasterFrames.length = rasterCount;
  }
  return { sections, domFrames, rasterFrames, liveIds, imageIds };
}

function canRenderPreviewLive({ node, rect, visibleArea, screenWidth }: ProjectedNode, { camera, size }: Viewport) {
  const minimumWidth = node.kind === "component" ? LIVE_COMPONENT_MIN_WIDTH : LIVE_FRAME_MIN_WIDTH;
  // A zoomed-in design can cover the entire viewport while only part of the design fits.
  const availableArea = Math.min(screenWidth, size.w) * Math.min(rect.h * camera.z, size.h);
  return screenWidth >= minimumWidth && visibleArea >= availableArea * MIN_LIVE_FRACTION;
}

function rankCandidate(candidates: ProjectedNode[], item: ProjectedNode, limit: number) {
  // Break ties in projection order, the same order used to paint each layer.
  if (candidates.length === limit && candidates[limit - 1]!.visibleArea >= item.visibleArea) return;
  let position = candidates.length;
  while (position > 0 && candidates[position - 1]!.visibleArea < item.visibleArea) position--;
  candidates.splice(position, 0, item);
  if (candidates.length > limit) candidates.pop();
}

/** Viewers can play any frame or component; the session and its input stay local to them. */
export function canInteract(node: Pick<CanvasNode, "kind"> | null | undefined) {
  return node?.kind === "frame" || node?.kind === "component";
}

function keepEligible(previous: ReadonlySet<string>, retained: Set<string>) {
  if (retained.size < 2) return retained;
  const eligible = new Set<string>();
  for (const id of previous) if (retained.has(id)) eligible.add(id);
  return eligible;
}
