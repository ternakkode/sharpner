import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AUTO_ROW_GAP, CATALOG_ROW_GAP, contains, familyOf, rectBounds, TABLE_HEAD, TABLE_PAD_Y, type CatalogLabel, type CatalogTable, type Rect } from "../shared/layout";
import { previewCurrent, renderedHtml, type CanvasNode, type CommentAnchor, type CommentThread, type DesignSystem } from "../shared/types";
import { commentPoint } from "../shared/comments";
import { scopeDesign } from "../shared/component-scope";
import { componentName } from "../shared/specimens";
import { specimenWidth } from "../shared/catalog-specimens";
import type { SectionContents } from "./canvas-layout";
import { colorFor } from "./api";
import { toast } from "./toast";
import { Avatar } from "./Avatar";
import { ThumbnailCache, previewSize, thumbnailSource, type PreviewImage } from "./thumbnail-cache";
import { PreviewLoader } from "./preview-loader";
import { applyTouch, TouchNavigator } from "./touch-gestures";
import { canvasGestureBoundary } from "./canvas-gesture-boundary";
import { marqueeCommit, marqueeRect, marqueeSelection, sameSelection } from "./canvas-marquee";
import type { Room } from "./room";
import { canInteract, HI_RES_MIN_PIXELS, planCanvasRendering, type Camera as Cam, type ProjectedNode } from "./canvas-render-plan";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { IconLayout, IconMaximize, IconMessageCircle, IconMinus, IconPlayerPlay, IconPlayerStop, IconPlus, IconPointer, IconRotateClockwise, IconCheck } from "@tabler/icons-react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { usePreviewPrefetch } from "./hooks/use-preview-prefetch";
import { MAX_CANVAS_ZOOM, sceneTransform } from "./canvas-navigation";
import { anchoredToHidden, CanvasLayout } from "./canvas-layout";
import { LiveFrame } from "./live-frame";
import { previewAnimationShare } from "../shared/preview-pacing";
import { InteractionFrame } from "./InteractionFrame";
import { INTERACTION_READY_TIMEOUT_MS } from "../shared/interaction-document";
import { fitLabel, LABEL_FONT, LABEL_ROOM, labelBaseline } from "./canvas-labels";

type Tier = "lo" | "hi";

/** Nested labels sit in the gap above their node: a row gap, or a section's padding. They hide once it can't hold them. */
const labelsFit = (gap: number, z: number) => gap * z >= LABEL_ROOM;
/** How long a newly appeared node takes to rack-focus in. */
const MATERIALIZE_MS = 700;
/** When an agent finishes, the trace closes the outline, then fades. Together they match Room's agentDone lifetime. */
const CLOSE_MS = 500;
const SETTLE_MS = 900;
/** One lap of the graphite trace, and one pass of the sheen; both layers read the same clock. */
const TRACE_MS = 2800;
const SHEEN_MS = 3200;
const tracePhase = (t: number) => (t % TRACE_MS) / TRACE_MS;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const camKey = (pageId: string) => `sharpner:cam:${pageId}`;

type Props = {
  room: Room;
  fileId: string;
  pageId: string;
  selection: string[];
  /** Opening a link or traversing history fits its selection; local selections leave the camera alone. */
  selectionFocus?: { ids: string[] };
  onSelect: (ids: string[]) => void;
  /** The selection a marquee covers while it is dragged, before onSelect commits it; null otherwise. */
  onMarqueeSelection?: (ids: string[] | null) => void;
  /** Link viewers can look around but never select, move, delete, or add anything. */
  readOnly?: boolean;
  /** Leave component nodes, and sections they empty, off this viewer's canvas. Nothing is sent to the room. */
  hideComponents?: boolean;
  /** The design this viewer is playing, owned by the editor so page and selection changes can end it. */
  interactionId?: string | null;
  inspectingId?: string;
  onInteract?: (id: string | null) => void;
  commentMode?: boolean;
  /** Members switch between selecting and placing comments from the zoom notch's tools. Absent for link viewers. */
  onChat?: () => void;
  chatOpen?: boolean;
  onCommentMode?: (on: boolean) => void;
  activeCommentId?: string | null;
  commentFocus?: { id: string; request: number } | null;
  onPlaceComment?: (anchor: CommentAnchor) => void;
  onOpenComment?: (thread: CommentThread) => void;
  draftComment?: CommentAnchor | null;
};

export const Canvas = memo(function Canvas({ room, fileId, pageId, selection, selectionFocus, onSelect, onMarqueeSelection, readOnly = false, hideComponents = false, inspectingId, interactionId, onInteract, commentMode = false, onChat, chatOpen, onCommentMode, activeCommentId, commentFocus, onPlaceComment, onOpenComment, draftComment }: Props) {
  const editorVersion = useSyncExternalStore(room.subscribe, room.getEditorVersion);
  // Phones keep the zoom level and Fit in the bottom-right notch; the tools and steps need more room.
  const narrow = useMediaQuery("(max-width: 700px)");
  const rootRef = useRef<HTMLDivElement>(null);
  const [playbackReset, setPlaybackReset] = useState(0);
  // The editor only passes a design that may still be played (see `playbackValid`).
  const playingNode = interactionId ? room.nodes.get(interactionId) : undefined;
  const playingId = playingNode?.id;
  // While playing, the canvas only navigates; the played design receives its own input.
  const navigationOnly = readOnly || !!playingId;
  const stopInteraction = useCallback((reason?: "timeout") => {
    onInteract?.(null);
    rootRef.current?.focus({ preventScroll: true });
    if (reason === "timeout") toast("This interaction didn’t finish loading. Try Interact again.", { tone: "error" });
  }, [onInteract]);
  const startInteraction = useCallback((id: string) => {
    if (canInteract(room.nodes.get(id)) && room.status === "open") onInteract?.(id);
  }, [room, onInteract]);
  const playback = useMemo(() => ({ reset: playbackReset, stop: stopInteraction }), [playbackReset, stopInteraction]);
  // A member clicks or taps a design that is already selected to interact with it. The start waits out the
  // double-click window, and the next press cancels it, so a double-click on the selection still fits it.
  const startSoon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startRef = useRef(startInteraction);
  startRef.current = startInteraction;
  /** Returns whether a start was pending, which makes this press the second of a double-click. */
  const cancelStart = () => {
    const pending = startSoon.current !== undefined;
    clearTimeout(startSoon.current);
    startSoon.current = undefined;
    return pending;
  };
  const interactSoon = (id: string) => {
    cancelStart();
    if (!onInteract || !canInteract(room.nodes.get(id))) return;
    startSoon.current = setTimeout(() => { startSoon.current = undefined; startRef.current(id); }, CLICK_TO_INTERACT_DELAY_MS);
  };
  useEffect(() => () => { cancelStart(); }, []);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(camKey(pageId)) ?? "null") as Cam | null;
    } catch {
      return null;
    }
  }, [pageId]);
  const [cam, setCamState] = useState<Cam>(saved ?? { x: 0, y: 0, z: 1 });
  const [cameraReady, setCameraReady] = useState(Boolean(saved) && !selectionFocus?.ids.some((id) => room.nodes.get(id)?.pageId === pageId));
  const camRef = useRef(cam);
  const needsFit = useRef(!saved);
  const [settled, setSettled] = useState(true);
  const [hidden, setHidden] = useState(() => document.hidden);
  useEffect(() => {
    const changed = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", changed);
    changed();
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  const prefetchPreviews = usePreviewPrefetch() && !hidden;
  const raf = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const live = useRef(new Set<string>());
  const [spaceDown, setSpaceDown] = useState(false);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // A marquee shows its selection here while dragging and writes it to the URL once, on release.
  const [marquee, setMarquee] = useState<{ rect: Rect; selection: string[] } | null>(null);
  const shownSelection = marquee?.selection ?? selection;
  const selectionRef = useRef(shownSelection);
  selectionRef.current = shownSelection;
  // The editor's selection toolbar follows the drag too. It is told only when the covered set changes,
  // and once more (null) when the marquee ends or this page's canvas unmounts.
  const marqueeIds = marquee?.selection ?? null;
  const reportMarquee = useRef(onMarqueeSelection);
  reportMarquee.current = onMarqueeSelection;
  useEffect(() => { reportMarquee.current?.(marqueeIds); }, [marqueeIds]);
  useEffect(() => () => reportMarquee.current?.(null), []);

  const layout = useMemo(() => new CanvasLayout(room), [room]);
  const { frames, rects, renderIndex, catalogs, nodes, labels: catalogLabels, tables: catalogTables, tableCells, sectionContents } = layout.page(pageId, hideComponents);
  const rectOf = (f: CanvasNode) => rects.get(f.id)!;
  const { navigationRects, navigation } = layout.navigation(pageId, size, activeCommentId, hideComponents);
  const navigationRef = useRef(navigation);
  navigationRef.current = navigation;
  const fitted = useRef(navigation.overview);

  // Between repaints a gesture can transform the grid, raster and live layers together.
  // Hit testing always uses camRef, including movements within the painted margin.
  const scene = useRef<HTMLDivElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const showZoom = (z: number) => {
    const button = zoomButton.current;
    const percent = Math.round(z * 100) + "%";
    if (!button || button.textContent === percent) return;
    button.textContent = percent;
    button.setAttribute("aria-label", `Zoom ${percent}, reset to 100%`);
  };
  const transformScene = useRef<((next: Cam) => boolean) | null>(null);
  const publishCamera = useCallback(() => {
    raf.current = 0;
    if (!transformScene.current?.(camRef.current)) {
      setCamState(camRef.current);
      setCameraReady(true);
      setSettled(false);
    }
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => {
      setCamState(camRef.current);
      setSettled(true);
      localStorage.setItem(camKey(pageId), JSON.stringify(camRef.current));
    }, 220);
  }, [pageId]);

  const setCam = useCallback((next: Cam | ((c: Cam) => Cam)) => {
    const current = camRef.current;
    const bounded = navigationRef.current.constrain(typeof next === "function" ? next(current) : next);
    if (current.x === bounded.x && current.y === bounded.y && current.z === bounded.z) { setCameraReady(true); return; }
    camRef.current = bounded;
    // Pointer samples accumulate against the newest camera. Publish just once per paint.
    if (!raf.current) raf.current = requestAnimationFrame(publishCamera);
  }, [publishCamera]);

  // The canvas is fixed in the editor. Measure its origin at layout changes, outside input handlers.
  const origin = useRef({ left: 0, top: 0 });
  useLayoutEffect(() => {
    const el = rootRef.current!;
    const measure = () => {
      const { left, top } = el.getBoundingClientRect();
      origin.current = { left, top };
      const w = el.clientWidth, h = el.clientHeight;
      setSize((prev) => prev.w === w && prev.h === h ? prev : { w, h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  }, []);

  useEffect(() => canvasGestureBoundary(rootRef.current!), []);

  /**
   * Glides the camera to `target`: zoom eases in log space and the viewport centre travels in world space,
   * so content doesn't swing sideways mid-zoom. Any direct input (wheel, drag) cancels it.
   */
  const tween = useRef(0);
  const animateCam = useCallback((target: Cam, ms = 280) => {
    cancelAnimationFrame(tween.current);
    target = navigationRef.current.constrain(target);
    if (reducedMotion) return setCam(target);
    const from = camRef.current, t0 = performance.now();
    const center = (c: Cam) => ({ x: (size.w / 2 - c.x) / c.z, y: (size.h / 2 - c.y) / c.z });
    const a = center(from), b = center(target);
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - k) ** 3;
      const z = Math.exp(Math.log(from.z) + (Math.log(target.z) - Math.log(from.z)) * e);
      const cx = a.x + (b.x - a.x) * e, cy = a.y + (b.y - a.y) * e;
      camRef.current = navigationRef.current.constrain({ z, x: size.w / 2 - cx * z, y: size.h / 2 - cy * z });
      cancelAnimationFrame(raf.current);
      publishCamera();
      if (k < 1) tween.current = requestAnimationFrame(step);
    };
    tween.current = requestAnimationFrame(step);
  }, [size, setCam, publishCamera, reducedMotion]);
  const stopTween = () => cancelAnimationFrame(tween.current);

  // Resize, live layout changes and old saved cameras must obey the same limits as direct gestures.
  useLayoutEffect(() => {
    if (!size.w || !size.h || room.status !== "open") return;
    // A view still resting on the old overview follows the new one unless that would zoom it out, so a small page stays centred.
    const was = fitted.current, now = navigationRef.current, current = camRef.current;
    fitted.current = now.overview;
    const follows = current.x === was.x && current.y === was.y && current.z === was.z && current.z <= now.minZoom;
    const bounded = follows ? now.overview : now.constrain(current);
    if (current.x === bounded.x && current.y === bounded.y && current.z === bounded.z) return;
    cancelAnimationFrame(tween.current);
    setCam(bounded);
  }, [size.w, size.h, room.status, navigation.bounds.x, navigation.bounds.y, navigation.bounds.w, navigation.bounds.h, setCam]);

  useEffect(() => () => {
    cancelAnimationFrame(tween.current);
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    clearTimeout(settleTimer.current);
  }, []);

  useEffect(() => {
    const thread = commentFocus && room.comments.get(commentFocus.id);
    const anchor = draftComment ?? thread?.anchor;
    if (!anchor || anchor.unpinned || anchor.pageId !== pageId || !size.w) return;
    const point = commentPoint(anchor, rects);
    const current = camRef.current;
    const z = clamp(current.z, 0.5, 2);
    // A pin that is already in comfortable view stays put, so opening the comments column, which narrows the canvas,
    // or choosing a visible pin doesn't move the designs under the pointer.
    const sx = point.x * current.z + current.x, sy = point.y * current.z + current.y;
    if (z === current.z && sx >= 48 && sx <= size.w - 48 && sy >= 96 && sy <= size.h - 96) return;
    animateCam({ z, x: size.w / 2 - point.x * z, y: size.h / 2 - point.y * z });
  }, [commentFocus?.request, draftComment, size.w, size.h]);

  const fitTo = useCallback((rects: Rect[], maxZ = 1) => {
    if (!size.w) return;
    const target = navigationRef.current.fit(rects, maxZ);
    animateCam(target);
  }, [size, animateCam]);

  // Jump directly to the fitted camera, before painting or requesting any live content.
  const focusedSelection = useRef<Props["selectionFocus"]>(undefined);
  useLayoutEffect(() => {
    if (!size.w || !size.h || room.status !== "open") return;
    const targets = selectionFocus && focusedSelection.current !== selectionFocus
      ? selectionFocus.ids.flatMap((id) => rects.get(id) ?? []) : [];
    if (!targets.length && !needsFit.current) return;
    if (targets.length) focusedSelection.current = selectionFocus;
    needsFit.current = false;
    cancelAnimationFrame(tween.current);
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    clearTimeout(settleTimer.current);
    const target = navigationRects.length ? navigation.fit(targets, 1) : { x: size.w / 2 - 400, y: size.h / 2 - 300, z: 1 };
    camRef.current = target;
    setCamState(target);
    setCameraReady(true);
    setSettled(true);
    settleTimer.current = setTimeout(() => localStorage.setItem(camKey(pageId), JSON.stringify(camRef.current)), 220);
  }, [selectionFocus, size, room.status, rects, navigation, navigationRects, pageId]);

  // The chat sheet can cover a selection without changing the saved camera.
  // Fit on a viewport resize only, so panning while reading the chat stays free.
  useEffect(() => {
    if (!chatOpen || !size.w || !size.h || draftComment || commentFocus || !cameraReady) return;
    const targets = selection.flatMap(id => rects.get(id) ?? []);
    if (!targets.length && frames.length !== 1) return;
    cancelAnimationFrame(tween.current);
    setCam(navigationRef.current.fit(targets, 1));
  }, [chatOpen, size.w, size.h]);

  const zoomAt = useCallback((sx: number, sy: number, factor: number, animate = false) => {
    const c = camRef.current;
    const z = clamp(c.z * factor, navigationRef.current.minZoom, MAX_CANVAS_ZOOM);
    const target = { z, x: sx - (sx - c.x) * (z / c.z), y: sy - (sy - c.y) * (z / c.z) };
    animate ? animateCam(target, 200) : setCam(target);
  }, [setCam, animateCam]);

  const toWorld = useCallback((sx: number, sy: number) => {
    const c = camRef.current;
    return { x: (sx - c.x) / c.z, y: (sy - c.y) / c.z };
  }, []);

  /** Topmost frame under a screen point, else the innermost section around it. */
  const hitTest = (sx: number, sy: number) => {
    const { x, y } = toWorld(sx, sy);
    const candidates = renderIndex?.query({ left: x, top: y, right: x, bottom: y }) ?? frames;
    let section: CanvasNode | undefined;
    for (let i = candidates.length - 1; i >= 0; i--) {
      const node = candidates[i]!, rect = rectOf(node);
      if (!contains(rect, x, y)) continue;
      if (node.kind !== "section") return node.id;
      if (!section || rect.w * rect.h <= rectOf(section).w * rectOf(section).h) section = node;
    }
    return section?.id ?? null;
  };

  // ---- visibility & level of detail -----------------------------------------

  const dpr = devicePixelRatio;
  const highImages = useRef(new Set<string>());
  const renderPlan = useMemo(() => planCanvasRendering(frames, rects, {
    camera: cam,
    size,
    pixelRatio: dpr,
    ready: cameraReady,
    settled: settled && !hidden,
    interactionId: playingId,
    previous: { liveIds: live.current, imageIds: highImages.current },
  }, renderIndex), [frames, rects, renderIndex, cam, size, dpr, cameraReady, settled, hidden, playingId]);
  live.current = renderPlan.liveIds;
  highImages.current = renderPlan.imageIds;
  const { sections: visibleSections, domFrames, rasterFrames } = renderPlan;
  const liveIds = [...renderPlan.liveIds];
  // Live previews split one animation budget, so more of them on screen cost the main thread no more.
  const animationShare = previewAnimationShare(liveIds.length);
  // Replace interest atomically. Clearing it between two views can evict a frame they share.
  useLayoutEffect(() => { room.needSources(liveIds); }, [room, liveIds.join(",")]);
  useLayoutEffect(() => () => room.needSources([]), [room]);

  // Paint the small frames onto the raster layer, in sync with the DOM layer's transform.
  const rasterRef = useRef<HTMLCanvasElement>(null);
  const traceHost = useRef<HTMLDivElement>(null);
  const raster = useRef<ReturnType<typeof createRasterLayer> | null>(null);
  const now = performance.now();
  useLayoutEffect(() => {
    // Switching pages replaces the canvas in the same commit. Transfer the
    // bounded caches, never the old page's draw callback or animation.
    const layer = waitingLayers.get(room) ?? createRasterLayer();
    waitingLayers.delete(room);
    raster.current = layer;
    return () => {
      layer.detach();
      raster.current = null;
      waitingLayers.set(room, layer);
      queueMicrotask(() => {
        if (waitingLayers.get(room) !== layer) return;
        waitingLayers.delete(room);
        layer.dispose();
      });
    };
  }, [room]);

  // Multiple live frames can resize together. Accept only the latest measurement
  // from a document still mounted in this canvas, then lay the page out once.
  useEffect(() => {
    const heights = new Map<MessageEventSource, number>();
    let pending = 0;
    const apply = () => {
      pending = 0;
      const updates = new Map<string, number>();
      for (const frame of rootRef.current?.querySelectorAll<HTMLIFrameElement>("iframe[data-id]") ?? []) {
        const height = frame.contentWindow && heights.get(frame.contentWindow);
        if (frame.dataset.id && height) updates.set(frame.dataset.id, height);
      }
      heights.clear();
      if (updates.size) room.setHeights(updates);
    };
    const onMessage = (e: MessageEvent) => {
      const height = (e.data as { sharpnerHeight?: number } | null)?.sharpnerHeight;
      if (!e.source || typeof height !== "number") return;
      heights.set(e.source, height);
      if (!pending) pending = requestAnimationFrame(apply);
    };
    addEventListener("message", onMessage);
    return () => { removeEventListener("message", onMessage); cancelAnimationFrame(pending); };
  }, [room]);

  // ---- wheel: pan, pinch/ctrl to zoom -----------------------------------------

  useEffect(() => {
    const el = rootRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(tween.current);
      const b = origin.current;
      if (e.ctrlKey || e.metaKey) {
        const d = clamp(e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, -60, 60);
        zoomAt(e.clientX - b.left, e.clientY - b.top, Math.exp(-d * 0.01));
      } else {
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        setCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, setCam]);

  // ---- keyboard ---------------------------------------------------------------

  useEffect(() => {
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement).closest?.("input, textarea, [contenteditable=true]");
    const down = (e: KeyboardEvent) => {
      if (inspectingId) return;
      // Input inside the played design never reaches here; Escape inside it is handled by its bridge.
      if (playingId) {
        const busy = typing(e) || (e.target as HTMLElement).closest?.("[role=dialog],[role=menu],[role=listbox]");
        if (e.key === "Escape" && !busy && !e.defaultPrevented) { e.preventDefault(); stopInteraction(); }
        return;
      }
      if (typing(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const center = () => [size.w / 2, size.h / 2] as const;
      if (e.code === "Space") {
        setSpaceDown(true);
        e.preventDefault();
      } else if (e.shiftKey && e.code === "Digit1") {
        fitTo([]);
      } else if (e.shiftKey && e.code === "Digit2") {
        const targets = selectionRef.current.flatMap((id) => rects.get(id) ?? []);
        if (targets.length) fitTo(targets, 2);
      } else if ((e.shiftKey || mod) && e.code === "Digit0") {
        e.preventDefault();
        zoomAt(...center(), 1 / camRef.current.z, true);
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomAt(...center(), 1.25, true);
      } else if (mod && e.key === "-") {
        e.preventDefault();
        zoomAt(...center(), 0.8, true);
      } else if (readOnly) {
        return;
      } else if (mod && e.key === "a") {
        e.preventDefault();
        onSelect(nodes.map((f) => f.id));
      } else if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest?.("[role=dialog]")) {
        onSelect([]);
      }
    };
    const up = (e: KeyboardEvent) => e.code === "Space" && setSpaceDown(false);
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
    };
  }, [inspectingId, playingId, stopInteraction, size, fitTo, rects, zoomAt, readOnly, onSelect, nodes]);

  // ---- pointer: pan, select, marquee ------------------------------------------
  // Members only view the canvas: dragging a design pans, it never moves it. Agents rearrange designs.

  const gesture = useRef<
    | { kind: "pan"; sx: number; sy: number; moved: boolean; hit?: boolean; again?: string }
    | { kind: "marquee"; wx: number; wy: number; base: string[]; selection: string[] | null }
    | null
  >(null);

  const local = (e: React.PointerEvent) => {
    const b = origin.current;
    return { sx: e.clientX - b.left, sy: e.clientY - b.top };
  };

  const placeComment = (sx: number, sy: number) => {
    if (readOnly) return;
    const point = toWorld(sx, sy);
    const nodeId = hitTest(sx, sy);
    const rect = nodeId ? rects.get(nodeId) : undefined;
    onPlaceComment?.({ pageId, nodeId, x: point.x - (rect?.x ?? 0), y: point.y - (rect?.y ?? 0) });
  };

  // Touch navigates and selects.
  const touch = useRef(new TouchNavigator());
  const onTouch = (e: React.PointerEvent, phase: "down" | "move" | "up" | "cancel") => {
    const { sx, sy } = local(e);
    const nav = touch.current;
    const action = phase === "down" ? nav.down(e.pointerId, sx, sy, e.timeStamp, e.isPrimary)
      : phase === "move" ? nav.move(e.pointerId, sx, sy)
      : phase === "up" ? nav.up(e.pointerId, e.timeStamp)
      : nav.cancel(e.pointerId);
    if (action.type === "doubletap") {
      const id = hitTest(action.x, action.y);
      const frame = id && room.nodes.get(id);
      if (frame) fitTo([rectOf(frame)], frame.kind === "section" ? 1 : 4);
    } else if (action.type === "tap") {
      if (navigationOnly) return;
      if (commentMode) return placeComment(action.x, action.y);
      const hit = hitTest(action.x, action.y);
      if (hit && selection.length === 1 && selection[0] === hit) interactSoon(hit);
      onSelect(hit ? [hit] : []);
    } else if (action.type !== "none") {
      setCam((c) => applyTouch(c, action, navigationRef.current.minZoom, MAX_CANVAS_ZOOM));
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const doublePress = cancelStart();
    if (e.pointerType === "touch") {
      stopTween();
      rootRef.current!.setPointerCapture(e.pointerId);
      return onTouch(e, "down");
    }
    if (e.button !== 0 && e.button !== 1) return;
    stopTween();
    const { sx, sy } = local(e);
    if (commentMode && !readOnly && e.button === 0 && !spaceDown) return placeComment(sx, sy);
    const hit = navigationOnly ? null : hitTest(sx, sy);
    rootRef.current!.setPointerCapture(e.pointerId);
    if (!navigationOnly && e.button === 0 && !spaceDown && !hit && e.shiftKey) {
      const w = toWorld(sx, sy);
      gesture.current = { kind: "marquee", wx: w.x, wy: w.y, base: selection, selection: null };
      return;
    }
    if (hit && e.button === 0 && !spaceDown) {
      onSelect(e.shiftKey ? (selection.includes(hit) ? selection.filter((s) => s !== hit) : [...selection, hit]) : selection.includes(hit) ? selection : [hit]);
    }
    const again = hit && e.button === 0 && !spaceDown && !e.shiftKey && !doublePress && selection.length === 1 && selection[0] === hit ? hit : undefined;
    gesture.current = { kind: "pan", sx, sy, moved: false, hit: !!hit, again };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") return onTouch(e, "move");
    const { sx, sy } = local(e);
    if (!readOnly) room.setPresence({ cursor: toWorld(sx, sy) });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pan") {
      const dx = sx - g.sx, dy = sy - g.sy;
      if (!g.moved && Math.hypot(dx, dy) < 3) return;
      g.moved = true;
      g.sx = sx;
      g.sy = sy;
      setCam((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
    } else {
      const rect = marqueeRect({ x: g.wx, y: g.wy }, toWorld(sx, sy));
      // The gesture keeps the latest result, since the release handler may run before this state renders.
      // An unchanged set keeps its array, so only a change in coverage reaches the editor.
      const candidates = renderIndex?.query(rectBounds(rect)).filter((node) => node.kind !== "section") ?? nodes;
      const covered = marqueeSelection(g.base, rect, candidates, rectOf);
      if (!g.selection || !sameSelection(g.selection, covered)) g.selection = covered;
      setMarquee({ rect, selection: g.selection });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") return onTouch(e, e.type === "pointercancel" ? "cancel" : "up");
    const g = gesture.current;
    gesture.current = null;
    setMarquee(null);
    // A click on empty canvas clears the selection; a click on a design selected it on pointer down.
    if (g?.kind === "pan" && !g.moved && !g.hit && !navigationOnly) onSelect([]);
    if (g?.kind === "pan" && !g.moved && g.again && !navigationOnly) interactSoon(g.again);
    if (g?.kind === "marquee") {
      // The URL update renders together with the cleared marquee, so the old selection never shows in between.
      const next = marqueeCommit(selection, g.selection);
      if (next) onSelect(next);
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    cancelStart();
    if (commentMode) return;
    const b = origin.current;
    const id = hitTest(e.clientX - b.left, e.clientY - b.top);
    const f = id && room.nodes.get(id);
    if (f) fitTo([rectOf(f)], f.kind === "section" ? 1 : 4);
  };

  // ---- render -----------------------------------------------------------------

  const peerSelections = useMemo(() => {
    const colors = new Map<string, string>();
    for (const peer of room.peers.values()) {
      if (peer.pageId === pageId) for (const id of peer.selection) colors.set(id, colorFor(peer.id));
    }
    return colors;
  }, [room, editorVersion, pageId]);
  const pins = useMemo(() => !readOnly && [...room.comments.values()].filter((t) => !t.anchor.unpinned && t.anchor.pageId === pageId && (t.resolvedAt === null || t.id === activeCommentId) && !anchoredToHidden(t.anchor, rects, room)).map((thread) => {
    const point = commentPoint(thread.anchor, rects);
    return <button key={thread.id} className={`comment-pin${thread.id === activeCommentId ? " active" : ""}${thread.resolvedAt ? " resolved" : ""}`}
      style={{ left: point.x, top: point.y }} aria-label={`Comment ${thread.number} by ${thread.firstMessage.author.name}: ${thread.firstMessage.body}`}
      aria-pressed={thread.id === activeCommentId} title={`#${thread.number} · ${thread.firstMessage.author.name}: ${thread.firstMessage.body}`}
      onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onPointerMove={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onOpenComment?.(thread); }}>
      {thread.resolvedAt ? <IconCheck aria-hidden /> : <Avatar id={thread.firstMessage.author.id} name={thread.firstMessage.author.name} src={thread.firstMessage.author.avatar} agent={thread.firstMessage.author.agent} />}
    </button>;
  }),
    [room, room.commentsRevision, readOnly, pageId, activeCommentId, rects, onOpenComment]);
  // Spend at most 512K extra device pixels during navigation, within the render plan's overscan.
  const pad = settled ? 0 : Math.floor(Math.min(112, Math.max(size.w, size.h) / 6,
    512 * 1024 / (2 * dpr * dpr * (size.w + size.h + 224))));
  const surface = useMemo(() => ({
    size: { w: size.w + 2 * pad, h: size.h + 2 * pad },
    cam: { x: cam.x + pad, y: cam.y + pad, z: cam.z },
  }), [size, cam, pad]);
  useLayoutEffect(() => {
    const el = scene.current!;
    el.style.transform = "";
    showZoom(cam.z);
    let lastZoom = cam.z;
    transformScene.current = pad ? (next) => {
      // Refresh the actual zoom controls when crossing either zoom limit.
      if ((cam.z === navigation.minZoom) !== (next.z === navigation.minZoom) ||
          (cam.z === MAX_CANVAS_ZOOM) !== (next.z === MAX_CANVAS_ZOOM)) return false;
      const change = sceneTransform(cam, next, size, pad);
      if (!change) return false;
      el.style.transform = `translate3d(${change.x}px,${change.y}px,0) scale(${change.scale})`;
      if (next.z !== lastZoom) showZoom(next.z);
      lastZoom = next.z;
      return true;
    } : null;
    // A newer pointer sample may have arrived while React prepared the next surface.
    transformScene.current?.(camRef.current);
  }, [cam, pad, size, navigation.minZoom, narrow]);
  const grid = 24 * cam.z;
  const selected = useMemo(() => new Set(shownSelection), [shownSelection]);

  useLayoutEffect(() => {
    const layer = raster.current!, canvas = rasterRef.current!;
    if (hidden) {
      layer.draw = () => {};
      layer.cache.setViewport([]);
      layer.highCache.setViewport([]);
      previewViewports.delete(canvas);
      return;
    }
    const catalog = { labels: catalogLabels, tables: catalogTables, cells: tableCells, contents: sectionContents };
    const upgrades = { cache: layer.highCache, enabled: prefetchPreviews, settled };
    const animation = reducedMotion ? null : animatedRegion(rasterFrames, surface.cam, room);
    const overlay = settled && animation && animation.until === Infinity
      ? traceOverlay(traceHost.current!, animation, surface.size, surface.cam, rasterFrames, room)
      : null;
    let lowRevision = -1, highRevision = -1;
    layer.draw = () => {
      const now = performance.now();
      // A camera or admission change invalidates the scene. A decoded batch
      // only changes the tiles it belongs to, including any repeated URL.
      const dirty = animation && lowRevision === layer.cache.revision && highRevision === layer.highCache.revision
        && !layer.cache.retryDue && !layer.highCache.retryDue ? animation : null;
      if (!overlay || !dirty) {
        const decoded = lowRevision !== -1 && !animation && !layer.fullPaint ? layer.decoded : undefined;
        lowRevision = layer.cache.revision;
        highRevision = layer.highCache.revision;
        paintRaster(canvas, surface.size, surface.cam, visibleSections, rasterFrames, selected, peerSelections, catalogs, catalog,
          { agent: room.agentActivity, done: room.agentDone, appeared: room.appeared, now, reducedMotion, separateTraces: !!overlay },
          layer.cache, upgrades, dirty, decoded);
      }
      overlay?.draw(now);
      if (animation && now < animation.until) layer.schedule();
    };
    layer.paint();
    return () => overlay?.dispose();
  }, [renderPlan, surface, selected, room, editorVersion, reducedMotion, prefetchPreviews, hidden]);

  return <>
    <div
      ref={rootRef}
      tabIndex={-1}
      className={`canvas${spaceDown || gesture.current?.kind === "pan" ? " panning" : ""}${commentMode ? " commenting" : ""}`}
      data-ready={cameraReady || undefined}
      data-moving={!settled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // Capture is lost after every pointerup, when the gesture is already gone. Losing it mid-drag ends a
      // marquee like a release, so its selection is committed rather than dropped by the next gesture.
      onLostPointerCapture={(e) => {
        if (e.pointerType === "touch") onTouch(e, "cancel");
        else if (gesture.current?.kind === "marquee") onPointerUp(e);
      }}
      onPointerLeave={() => room.setPresence({ cursor: null })}
      onDoubleClick={onDoubleClick}
    >
      <div ref={scene} className="canvas-scene" style={{
        inset: -pad,
        backgroundSize: grid < 8 ? "0 0" : `${grid}px ${grid}px`,
        backgroundPosition: `${surface.cam.x}px ${surface.cam.y}px`,
      }}>
        <canvas ref={rasterRef} className="raster" style={{ width: surface.size.w, height: surface.size.h }} />
        <div ref={traceHost} className="raster" aria-hidden="true" />
        <div
          className={`world${labelsFit(AUTO_ROW_GAP, cam.z) ? "" : " crowded"}${labelsFit(CATALOG_ROW_GAP, cam.z) ? "" : " catalog-crowded"}`}
          style={{ transform: `translate(${surface.cam.x}px, ${surface.cam.y}px) scale(${cam.z})`, ["--inv" as string]: 1 / cam.z }}
        >
          {domFrames.map(({ node: f, rect: r, screenWidth, visibleArea }) => (
            <FrameNode
              key={f.id}
              frame={f}
              label={nodeLabel(f, catalogs, tableCells)}
              catalog={catalogs.has(f.parentId ?? "")}
              x={r.x}
              y={r.y}
              height={r.h}
              tier={visibleArea > 0 && screenWidth * dpr > HI_RES_MIN_PIXELS ? "hi" : "lo"}
              live={live.current.has(f.id)}
              navigating={!settled || hidden}
              animationShare={animationShare}
              room={room}
              playback={f.id === playingId ? playback : undefined}
              // Members play from the selection toolbar; link viewers cannot select, so frames offer it.
              onPlay={readOnly && onInteract && canInteract(f) && screenWidth >= PLAY_BUTTON_MIN_WIDTH ? startInteraction : undefined}
              selected={selected.has(f.id)}
              peerColor={peerSelections.get(f.id)}
              agent={room.agentActivity.get(f.id)?.name ?? null}
              doneAt={room.agentDone.get(f.id)}
              fresh={now - (room.appeared.get(f.id) ?? -Infinity) < MATERIALIZE_MS}
            />
          ))}
          <PeerCursors room={room} pageId={pageId} />
          {pins}
          {!readOnly && draftComment?.pageId === pageId && <span className="comment-pin draft" role="img" aria-label="New comment location"
            style={{ left: commentPoint(draftComment, rects).x, top: commentPoint(draftComment, rects).y }}><IconPlus aria-hidden /></span>}
        </div>
        {marquee && (
          <div
            className="marquee"
            style={{ left: marquee.rect.x * cam.z + surface.cam.x, top: marquee.rect.y * cam.z + surface.cam.y, width: marquee.rect.w * cam.z, height: marquee.rect.h * cam.z }}
          />
        )}
      </div>
      {frames.length === 0 && room.status === "open" && (
        <div className="canvas-empty">
          <Empty className="flex-none fade-in"><EmptyHeader>
            <EmptyMedia variant="icon"><IconLayout aria-hidden /></EmptyMedia>
            <EmptyTitle>This page is empty</EmptyTitle>
            <EmptyDescription>{readOnly ? "Designs appear here as soon as they’re added." : onChat ? "Describe your first frame in Chat." : "Ask your agent to design something here."}</EmptyDescription>
          </EmptyHeader>{onChat && !chatOpen && <Button onPointerDown={(e) => e.stopPropagation()} onClick={onChat}>Open chat</Button>}</Empty>
        </div>
      )}
    </div>
    {playingNode && <div className="selection-bar interaction-controls floaty" role="toolbar" aria-label="Interaction playback"
      onPointerDown={(event) => event.stopPropagation()}>
      <span className="selection-name" title={playingNode.name}>{playingNode.name}</span>
      <span className="interaction-status"><span className="interaction-pulse" aria-hidden />Interacting</span>
      <Button variant="ghost" size="lg" className="selection-action" aria-label="Reset interaction" onClick={() => setPlaybackReset((value) => value + 1)}><IconRotateClockwise aria-hidden />Reset</Button>
      <Button variant="secondary" size="lg" className="selection-action" aria-label="Stop interaction" onClick={() => stopInteraction()}><IconPlayerStop aria-hidden />Stop<kbd className="selection-kbd" aria-hidden>Esc</kbd></Button>
    </div>}
    <div className={`zoom notch ${narrow ? "notch-br" : "notch-b"}`} role="toolbar" aria-label="Zoom" onPointerDown={(e) => e.stopPropagation()}
      // Space and Enter press the focused tool; they must not pan the canvas or start Interact. Shortcuts such as C
      // (comment) and Escape still work after a click on Fit or a tool.
      onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") e.stopPropagation(); }}>
      {onCommentMode && !narrow && <span className="zoom-well well">
        <Button variant="ghost" size="icon-lg" className="zoom-tool" aria-pressed={!commentMode} onClick={() => onCommentMode(false)} title="Select (Esc)" aria-label="Select">
          <IconPointer aria-hidden />
        </Button>
        <Button variant="ghost" size="icon-lg" className="zoom-tool" aria-pressed={commentMode} onClick={() => onCommentMode(true)} title={onChat ? "Pin a chat" : "Comment (C)"} aria-label={onChat ? "Pin a chat" : "Comment"}>
          <IconMessageCircle aria-hidden />
        </Button>
      </span>}
      <span className="zoom-well well">
        {!narrow && <Button variant="ghost" size="icon-lg" className="zoom-step" disabled={cam.z <= navigation.minZoom} onClick={() => zoomAt(size.w / 2, size.h / 2, 0.8, true)} title="Zoom out (⌘-)" aria-label="Zoom out">
          <IconMinus aria-hidden />
        </Button>}
        <Button ref={zoomButton} variant="ghost" size="lg" className="zoom-pct" onClick={() => zoomAt(size.w / 2, size.h / 2, 1 / camRef.current.z, true)} title="Zoom to 100% (⇧0)" />
        {!narrow && <Button variant="ghost" size="icon-lg" className="zoom-step" onClick={() => zoomAt(size.w / 2, size.h / 2, 1.25, true)} title="Zoom in (⌘+)" aria-label="Zoom in">
          <IconPlus aria-hidden />
        </Button>}
        <Button variant="ghost" size="icon-lg" className="zoom-fit" onClick={() => fitTo([])} title="Zoom to fit (⇧1)" aria-label="Zoom to fit">
          <IconMaximize aria-hidden />
        </Button>
      </span>
    </div>
  </>;
});

const PeerCursors = memo(function PeerCursors({ room, pageId }: { room: Room; pageId: string }) {
  useSyncExternalStore(room.subscribeCursors, room.getCursorVersion);
  return [...room.peers.values()].filter((p) => p.pageId === pageId && p.cursor && p.cid).map((p) => (
    <div key={p.cid} className="cursor" style={{ left: p.cursor!.x, top: p.cursor!.y, ["--c" as string]: colorFor(p.id) }}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden><path d="M2 1.5 L15.5 8.6 L9.3 10 L6.4 16 Z" fill="var(--c)" stroke="#0b0b0c" strokeWidth="1.2" strokeLinejoin="round" /></svg>
      <span>{p.name}</span>
    </div>
  ));
});

type FrameNodeProps = {
  frame: CanvasNode;
  label: string | null;
  /** Sits in a catalog section, whose tighter rows hide labels sooner. */
  catalog: boolean;
  x: number;
  y: number;
  height: number;
  tier: Tier;
  live: boolean;
  /** The camera is moving: live previews hold their animation frames. */
  navigating: boolean;
  /** The share of the main thread this node's live preview may animate with at rest. */
  animationShare: number;
  room: Room;
  /** Present only on the design being played. */
  playback?: { reset: number; stop: (reason?: "timeout") => void };
  onPlay?: (id: string) => void;
  selected: boolean;
  peerColor: string | undefined;
  /** Name of the agent working on this node right now, if any. */
  agent: string | null;
  /** When the agent finished, while the trace closes. */
  doneAt: number | undefined;
  /** Just appeared: rack-focus in. */
  fresh: boolean;
};

const noSubscription = () => () => {};

const FrameNode = memo(function FrameNode({ frame: f, label, catalog, x, y, height, tier, live, navigating, animationShare, room, playback, onPlay, selected, peerColor, agent, doneAt, fresh }: FrameNodeProps) {
  const { kind, name, width, height: authoredHeight, specimen, examples } = f;
  const renderedWidth = specimenWidth(f);
  const settling = doneAt !== undefined;
  const lo = thumbnailSource(f);
  const hi = thumbnailSource(f, true);
  const top = tier === "hi" && hi && hi !== lo ? hi : lo;
  // Leaving live rendering (often because a restyled thumbnail just arrived) keeps the live view
  // until the thumbnail that replaces it has loaded; an <img> whose src changes keeps painting its old image meanwhile.
  const [handoff, setHandoff] = useState(false);
  const [wasLive, setWasLive] = useState(live);
  if (wasLive !== live) { setWasLive(live); setHandoff(!live); }
  const topImage = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    if (!handoff) return;
    if (!top || topImage.current?.complete) { setHandoff(false); return; }
    const fallback = setTimeout(() => setHandoff(false), 4000);
    return () => clearTimeout(fallback);
  }, [handoff, top]);
  const needsDocument = live || handoff || !!playback;
  const cached = useSyncExternalStore(needsDocument ? room.subscribeDocuments : noSubscription, () => needsDocument ? room.sources.get(f.id) : undefined);
  // Playback starts at the matching revision. Live previews keep their backdrop through a source change.
  const source = cached && (!playback || cached.rev === f.rev) ? cached.source : undefined;
  const design = useSyncExternalStore(source !== undefined ? room.subscribeDocuments : noSubscription, () => source !== undefined ? room.design() : undefined);
  const tokens = design?.tokens;
  const html = useMemo(() => source === undefined || (kind !== "component" && kind !== "tokens") ? source
    : renderedHtml({ kind, name, width, height: authoredHeight, specimen, examples }, source, tokens === undefined ? undefined : { tokens }),
  [kind, name, width, authoredHeight, specimen, examples, source, tokens]);
  const candidate = useMemo(() => {
    if (html === undefined || !design) return;
    const scoped = scopeDesign(html, design);
    return { html, scoped, ...room.requirements(scoped) };
  }, [room, html, design]);
  useLayoutEffect(() => { room.needComponents(f.id, candidate?.ids ?? []); }, [room, f.id, candidate]);
  useLayoutEffect(() => () => room.needComponents(f.id, []), [room, f.id]);
  // Never run an incomplete document. Keep the prior live view until all of a
  // replacement's definitions arrive. Playback always requires the current revision.
  const [shown, setShown] = useState<typeof candidate>();
  const current = candidate?.ready ? candidate : undefined;
  const preview = playback || !needsDocument ? undefined : current ?? shown;
  if (preview !== shown) setShown(preview);
  const cls = ["frame", f.kind, playback && "interacting", f.parentId && "nested", catalog && "catalog-item", selected && "selected", agent && "working", settling && "settle", fresh && "fresh", outdated(f) && "outdated"].filter(Boolean).join(" ");
  return (
    <div
      className={cls}
      data-frame={f.id}
      style={{ left: x, top: y, width: renderedWidth, height, ["--peer" as string]: peerColor }}
    >
      {label && <div className="frame-label">{label}</div>}
      {agent && <div className="agent-chip"><span className="spinner-ring agent-spinner" aria-hidden />{agent}</div>}
      <div className="frame-body">
        {lo && <img ref={top === lo ? topImage : undefined} src={lo} fetchPriority={selected ? "high" : "auto"} alt="" draggable={false} decoding="async" onLoad={top === lo ? () => setHandoff(false) : undefined} />}
        {tier === "hi" && hi && hi !== lo && <img ref={topImage} src={hi} fetchPriority={selected ? "high" : "auto"} alt="" draggable={false} decoding="async" onLoad={() => setHandoff(false)} />}
        {!lo && !preview && !playback && <div className="frame-placeholder">{f.kind === "image" ? "" : "Rendering…"}</div>}
        {preview && <LiveFrame id={f.id} html={preview.html} design={preview.scoped} width={renderedWidth} height={height} paused={navigating} share={animationShare} />}
        {playback && (!current
          ? <InteractionLoading onTimeout={() => playback.stop("timeout")} />
          // A new key is a new session: Reset, or any change to what the design renders.
          : <InteractionFrame key={`${f.rev}:${renderedWidth}:${designKey(current.scoped)}:${playback.reset}`} id={f.id} title={`Interact with ${f.name}`}
              html={current.html} design={current.scoped} width={renderedWidth} height={height} onStop={playback.stop} />)}
        {(agent || settling) && <AgentSheen />}
      </div>
      {(agent || settling) && <Trace doneAt={doneAt} />}
      {peerColor && <div className="peer-ring" />}
      {onPlay && !playback && <Button className="frame-play" variant="secondary" size="sm" aria-label={`Interact with ${f.name}`}
        onPointerDown={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); onPlay(f.id); }}>
        <IconPlayerPlay aria-hidden />Interact
      </Button>}
    </div>
  );
});

/** Long enough for the second press of a double-click (which fits the design) to cancel a click-to-interact. */
const CLICK_TO_INTERACT_DELAY_MS = 300;

/** Below this on-screen width a design is too small to use, and the button would cover it. */
const PLAY_BUTTON_MIN_WIDTH = 160;

/**
 * Restarts playback only when the content of the design it plays with changes (see `scopeDesign`). A design
 * revision can change before its new component sources arrive, so object identity alone would restart a
 * session twice.
 */
const designKeys = new WeakMap<DesignSystem, string>();
function designKey(design: DesignSystem) {
  let key = designKeys.get(design);
  if (key === undefined) {
    let hash = 0x811c9dc5;
    const text = [design.tokens, ...design.components.map((c) => `${c.tag}\0${c.html}`)].join("\u0001");
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    designKeys.set(design, key = `${text.length}:${(hash >>> 0).toString(36)}`);
  }
  return key;
}

/** The source has not arrived yet; give up with the same message as a document that never became ready. */
function InteractionLoading({ onTimeout }: { onTimeout: () => void }) {
  const timeout = useRef(onTimeout);
  timeout.current = onTimeout;
  useEffect(() => {
    const timer = setTimeout(() => timeout.current(), INTERACTION_READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);
  return <div className="interaction-loading" role="status"><span className="spinner-ring" aria-hidden />Loading interaction…</div>;
}

/** A negative delay fixed at mount puts a CSS loop on the shared clock: its phase at time t is (t % period) / period. */
const useClockDelay = (period: number) => useState(() => `${-(performance.now() % period)}ms`)[0];

function AgentSheen() {
  return <div className="agent-sheen" style={{ ["--sheen-delay" as string]: useClockDelay(SHEEN_MS) }} />;
}

/** The comet's dashes end at the same point; finishing stops the tail where it was and grows it into the full outline. */
function Trace({ doneAt }: { doneAt: number | undefined }) {
  const delay = useClockDelay(TRACE_MS);
  // The path is 100 units long, and a dash starts at -dashoffset.
  const closeFrom = doneAt === undefined ? undefined : -100 * tailStart(doneAt);
  return (
    <svg className="trace" style={{ ["--trace-delay" as string]: delay }} aria-hidden>
      <rect className="trace-rail" pathLength={100} />
      <rect className="trace-lead trace-tail" pathLength={100} style={closeFrom === undefined ? undefined : { strokeDashoffset: closeFrom }} />
      <rect className="trace-lead trace-body" pathLength={100} />
      <rect className="trace-lead trace-head" pathLength={100} />
    </svg>
  );
}

// ---- raster layer -------------------------------------------------------------

/**
 * Graphite's dark canvas tokens, which the canvas 2D context can't read from CSS: keep them in sync with `.dark` in
 * styles.css (--foreground, --canvas, --select, --faint, --muted-foreground, --border) and the frame rules beside it.
 * Selection is a two-tone ring: the canvas color inside, --select outside.
 */
const COLORS = {
  text: "#ededed", canvas: "#141415", select: "#fafafa", label: "#6e6e6e", muted: "#a3a3a3",
  box: "#1d1d20", edge: "rgba(0,0,0,0.55)", placeholder: "#1d1d20",
  component: "#b9a9d9", componentEdge: "rgba(185,169,217,0.55)", tokens: "#d9a9c2",
  tableRule: "rgba(255,255,255,0.1)", section: "rgba(237,237,237,0.018)", sectionEdge: "rgba(255,255,255,0.08)", sectionText: "#a3a3a3",
  chip: "rgba(20,20,21,0.86)", chipEdge: "rgba(255,255,255,0.08)",
};
const KIND_PREFIX: Record<CanvasNode["kind"], string> = { frame: "", image: "", section: "", component: "◆ ", tokens: "◎ " };

/**
 * Catalog rows already name the family in their gutter, so specimens show only their variant. A table's headers
 * name its cells, so they have no label of their own.
 */
function nodeLabel(f: CanvasNode, catalogs: ReadonlySet<string>, cells: ReadonlySet<string>) {
  if (cells.has(f.id)) return null;
  const name = catalogs.has(f.parentId ?? "") && familyOf(f.name) ? componentName(f.name).variant : f.name;
  return KIND_PREFIX[f.kind] + name;
}

/** Previews behind their node's revision: kept on screen, dimmed, until the renderer catches up. */
const OUTDATED_ALPHA = 0.45;
const outdated = (f: CanvasNode) => f.kind !== "image" && !!f.thumbHi && !previewCurrent(f);

// Image decodes and animations share one draw per frame. A page switch can
// reuse already decoded pixels. Closing the file releases the layer immediately.
const waitingLayers = new WeakMap<Room, ReturnType<typeof createRasterLayer>>();

function createRasterLayer() {
  let pending = 0;
  const loader = new PreviewLoader();
  const sharpLoader = new PreviewLoader({ maxBatches: 1, maxDecodes: 2 });
  const schedule = () => { if (!pending) pending = requestAnimationFrame(paint); };
  const paint = () => {
    cancelAnimationFrame(pending);
    pending = 0;
    layer.draw();
    layer.decoded.clear();
    layer.fullPaint = false;
  };
  const changed = (url?: string) => {
    if (url) layer.decoded.add(url);
    else layer.fullPaint = true;
    schedule();
  };
  const cache = new ThumbnailCache(changed, { loadImage: loader.load, prepareImages: loader.prepare });
  const highCache = new ThumbnailCache(changed, { maxEntries: 32, maxPixels: 12 * 1024 * 1024, maxConcurrent: 2, loadImage: sharpLoader.load, prepareImages: sharpLoader.prepare });
  const layer = {
    cache, highCache, schedule, paint, draw: () => {}, decoded: new Set<string>(), fullPaint: false,
    detach() {
      cancelAnimationFrame(pending);
      pending = 0;
      layer.draw = () => {};
    },
    dispose() {
      cache.dispose();
      highCache.dispose();
      loader.dispose();
      sharpLoader.dispose();
    },
  };
  return layer;
}

/** Per canvas, the preview last painted for each node and the preview it belongs to: it stays up while a replacement loads. */
const lastPainted = new WeakMap<HTMLCanvasElement, Map<string, { image: PreviewImage; url: string }>>();

type RasterUpgrades = { cache: ThumbnailCache | null; enabled: boolean; settled: boolean };
type PreviewViewport = {
  items: ProjectedNode[];
  size: { w: number; h: number };
  cam: Cam;
  selected: Set<string>;
  dpr: number;
  thumbnails: ThumbnailCache | null;
  highPreviews: ThumbnailCache | null;
  enabled: boolean;
  settled: boolean;
  thumbnailRevision?: number;
};
const previewViewports = new WeakMap<HTMLCanvasElement, PreviewViewport>();

function updateRasterPreviews(
  canvas: HTMLCanvasElement,
  viewport: PreviewViewport,
) {
  const { items, size, cam, selected, dpr, thumbnails, highPreviews, enabled, settled, thumbnailRevision } = viewport;
  const previous = previewViewports.get(canvas);
  if (previous?.items === items && previous.size === size && previous.cam === cam && previous.selected === selected &&
      previous.dpr === dpr && previous.thumbnails === thumbnails && previous.highPreviews === highPreviews &&
      previous.enabled === enabled && previous.settled === settled && previous.thumbnailRevision === thumbnailRevision &&
      !thumbnails?.retryDue && !highPreviews?.retryDue) return false;
  previewViewports.set(canvas, viewport);
  thumbnails?.setViewport(items.flatMap(({ node: f, rect: r, screenWidth: screenW, visibleArea: area }) => {
    const url = thumbnailSource(f);
    if (!url) return [];
    const x = r.x * cam.z + cam.x, y = r.y * cam.z + cam.y, height = r.h * cam.z;
    const distance = (x + screenW / 2 - size.w / 2) ** 2 + (y + height / 2 - size.h / 2) ** 2;
    const side = f.kind === "image" ? 400 : 256;
    const pixels = side * side * r.h / Math.max(1, r.w);
    const priority = (area > 0 ? 1e12 : 0) + (selected.has(f.id) ? 1e9 : 0) + area * 100 - distance;
    // Warm overview pixels only after the shown image is ready. The existing decoded-pixel,
    // entry and network budgets still apply, and current-revision requests always win admission.
    const alternatives = enabled && settled && area > 0 && thumbnails?.get(url)
      ? Object.values(f.thumbnails ?? {}).filter((t) => t.rev === f.rev && t.lo !== url).map((t) => ({ url: t.lo, pixels, priority: priority - 2e12 })) : [];
    return [{ url, pixels, priority }, ...alternatives];
  }));

  // Load small previews first. Sharpen visible content in a separate bounded queue, without
  // promoting DOM nodes, fetching sources, or downloading original uploaded images.
  const smallPreviewsReady = !thumbnails?.loading;
  highPreviews?.setViewport(items.flatMap(({ node: f, rect: r, screenWidth, visibleArea }) => {
    const lo = thumbnailSource(f), hi = f.thumbHi;
    if (f.kind === "image" || !lo || !hi || hi === lo || visibleArea <= 0 || screenWidth * dpr < 64) return [];
    const ready = highPreviews.get(hi);
    if (!ready && (!enabled || !settled || !smallPreviewsReady || !thumbnails?.get(lo))) return [];
    const x = r.x * cam.z + cam.x, y = r.y * cam.z + cam.y;
    const distance = (x + screenWidth / 2 - size.w / 2) ** 2 + (y + r.h * cam.z / 2 - size.h / 2) ** 2;
    // This layer hands off to a full DOM image at 280 device pixels. Leave some
    // headroom for filtering without keeping a full 1280px capture for every tile.
    const width = Math.max(1, Math.round(specimenWidth(f)));
    const side = Math.min(384, width);
    return [{ url: hi, resizeWidth: width > side ? side : undefined, pixels: side * side * r.h / Math.max(1, r.w), priority: (selected.has(f.id) ? 1e9 : 0) + visibleArea * 100 - distance }];
  }));
  return true;
}

// Outside this margin neither a node nor its labels, selection ring or agent trace can reach the canvas.
const RASTER_PAINT_MARGIN = LABEL_ROOM + 10;

function animatedRegion(items: ProjectedNode[], cam: Cam, room: Room) {
  if (!room.agentActivity.size && !room.agentDone.size && !room.appeared.size) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, until = 0;
  const now = performance.now();
  for (const { node, rect, visibleArea } of items) {
    if (!visibleArea) continue;
    const end = room.agentActivity.has(node.id) ? Infinity : Math.max(
      (room.agentDone.get(node.id) ?? -Infinity) + SETTLE_MS,
      (room.appeared.get(node.id) ?? -Infinity) + MATERIALIZE_MS);
    if (end <= now) continue;
    until = Math.max(until, end);
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.w);
    bottom = Math.max(bottom, rect.y + rect.h);
  }
  if (!until) return null;
  const margin = RASTER_PAINT_MARGIN;
  return { until, left: left * cam.z + cam.x - margin, top: top * cam.z + cam.y - margin,
    right: right * cam.z + cam.x + margin, bottom: bottom * cam.z + cam.y + margin };
}

export function paintRaster(
  canvas: HTMLCanvasElement,
  size: { w: number; h: number },
  cam: Cam,
  sections: ProjectedNode[],
  items: ProjectedNode[],
  selected: Set<string>,
  peers: Map<string, string>,
  catalogs: ReadonlySet<string>,
  catalog: { labels: CatalogLabel[]; tables: CatalogTable[]; cells: ReadonlySet<string>; contents?: ReadonlyMap<string, SectionContents> },
  fx: { agent: Map<string, unknown>; done: Map<string, number>; appeared: Map<string, number>; now: number; reducedMotion: boolean; separateTraces?: boolean },
  thumbnails: ThumbnailCache | null,
  upgrades?: RasterUpgrades,
  dirty: ReturnType<typeof animatedRegion> = null,
  decoded?: ReadonlySet<string>,
) {
  const dpr = devicePixelRatio;
  const highPreviews = upgrades?.cache ?? null;
  const w = Math.round(size.w * dpr), h = Math.round(size.h * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    dirty = null;
    decoded = undefined;
  }
  if (!dirty) {
    const reranked = updateRasterPreviews(canvas, { items, size, cam, selected, dpr, thumbnails, highPreviews,
      enabled: upgrades?.enabled ?? false, settled: upgrades?.settled ?? false,
      // Sharp upgrades wait for every small preview. Skip re-ranking the same
      // viewport while the initial requests are still decoding.
      thumbnailRevision: upgrades?.enabled && upgrades.settled && !thumbnails?.loading ? thumbnails?.revision : undefined });
    if (reranked) decoded = undefined;
  }
  if (decoded?.size) {
    let left = size.w, top = size.h, right = 0, bottom = 0;
    for (const { node, rect, screenWidth } of items) {
      const lo = thumbnailSource(node);
      if (!(lo && decoded.has(lo)) && !(node.thumbHi && decoded.has(node.thumbHi))) continue;
      const x = rect.x * cam.z + cam.x, y = rect.y * cam.z + cam.y;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x + screenWidth); bottom = Math.max(bottom, y + rect.h * cam.z);
    }
    if (left >= right || top >= bottom) return;
    dirty = { left, top, right, bottom, until: 0 };
  }

  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const left = dirty ? Math.floor(dirty.left * dpr) / dpr : 0;
  const top = dirty ? Math.floor(dirty.top * dpr) / dpr : 0;
  const right = dirty ? Math.ceil(dirty.right * dpr) / dpr : size.w;
  const bottom = dirty ? Math.ceil(dirty.bottom * dpr) / dpr : size.h;
  if (dirty) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();
  }
  ctx.clearRect(left, top, right - left, bottom - top);
  ctx.textBaseline = "alphabetic";
  const outsidePaint = (x: number, y: number, w: number, h: number) => x > right + RASTER_PAINT_MARGIN ||
    y > bottom + RASTER_PAINT_MARGIN || x + w < left - RASTER_PAINT_MARGIN || y + h < top - RASTER_PAINT_MARGIN;

  for (const { node: f, rect: r, screenWidth: sw } of sections) {
    const x = r.x * cam.z + cam.x, y = r.y * cam.z + cam.y, sh = r.h * cam.z;
    if (outsidePaint(x, y, sw, sh)) continue;
    const ring = selected.has(f.id) ? COLORS.select : peers.get(f.id);
    ctx.beginPath();
    ctx.roundRect(x, y, sw, sh, Math.min(16, 24 * cam.z));
    ctx.fillStyle = COLORS.section;
    ctx.fill();
    ctx.strokeStyle = ring ?? COLORS.sectionEdge;
    ctx.lineWidth = ring ? 2 : 1;
    ctx.stroke();
  }

  // Family tables: dashed rules in the gaps between cells, under their specimens. Inner rules give way once
  // they would crowd the cells; the box stays.
  if (catalog.tables.length) {
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = COLORS.tableRule;
  }
  for (const t of catalog.tables) {
    const x = t.x * cam.z + cam.x, y = t.y * cam.z + cam.y, w = t.w * cam.z, h = t.h * cam.z;
    if (outsidePaint(x, y, w, h)) continue;
    ctx.beginPath();
    ctx.roundRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h), Math.min(12, 16 * cam.z));
    if (TABLE_PAD_Y * cam.z >= 4) {
      for (const ry of [t.head, ...t.rows]) {
        const sy = Math.round(ry * cam.z + cam.y) + 0.5;
        ctx.moveTo(x, sy); ctx.lineTo(x + w, sy);
      }
      for (const cx of t.columns) {
        const sx = Math.round(cx * cam.z + cam.x) + 0.5;
        ctx.moveTo(sx, y); ctx.lineTo(sx, y + h);
      }
      // Specimens rule between their own cells, so these stop at the header.
      for (const c of t.headColumns ?? []) {
        const sx = Math.round(c.x * cam.z + cam.x) + 0.5;
        ctx.moveTo(sx, c.top * cam.z + cam.y); ctx.lineTo(sx, t.head * cam.z + cam.y);
      }
    }
    ctx.stroke();
  }
  if (catalog.tables.length) ctx.setLineDash([]);

  ctx.font = LABEL_FONT.node;
  const nodeBaseline = labelBaseline(ctx);
  let painted = lastPainted.get(canvas);
  if (!painted) lastPainted.set(canvas, painted = new Map());
  const paintedNow = dirty ? painted : new Map<string, { image: PreviewImage; url: string }>();
  for (const { node: f, rect: r, screenWidth: screenW } of items) {
    const x = r.x * cam.z + cam.x, y = r.y * cam.z + cam.y, sw = screenW, sh = r.h * cam.z;
    if (outsidePaint(x, y, sw, sh)) {
      if (dirty) continue;
      const previous = painted.get(f.id);
      if (previous) paintedNow.set(f.id, previous);
      continue;
    }
    const url = thumbnailSource(f);
    const sharper = f.kind !== "image" && f.thumbHi ? highPreviews?.get(f.thumbHi) : null;
    const box = !sharper && Boolean(url && thumbnails && !thumbnails.has(url));
    const current = sharper ?? (!box && url ? thumbnails?.get(url) ?? null : null);
    // A new revision's preview (after a source change) replaces the old one only once loaded,
    // instead of blanking the frame in between. Until then the old one is dimmed like any outdated preview:
    // the node's revision already has its new preview, so full opacity would pass old pixels off as current.
    const previous = !current && !box && url ? painted.get(f.id) : undefined;
    const kept = current ?? previous?.image ?? null;
    const replaced = !!previous && previous.url !== url;
    // The cache closes a bitmap it evicts, even one kept here. A closed bitmap measures 0x0 and
    // drawImage would throw on it, so it no longer counts as a preview.
    const { width: imageW, height: imageH } = kept ? previewSize(kept) : { width: 0, height: 0 };
    const img = imageW > 0 && imageH > 0 ? kept : null;
    if (img) paintedNow.set(f.id, { image: img, url: current ? url! : previous!.url });
    const born = fx.appeared.get(f.id);
    const fresh = fx.reducedMotion || born === undefined ? 1 : Math.min(1, (fx.now - born) / MATERIALIZE_MS);
    // A preview from an earlier revision (say, the previous revision) stays dimmed until its re-render lands.
    ctx.globalAlpha = (1 - (1 - fresh) ** 3) * (img && (outdated(f) || replaced) ? OUTDATED_ALPHA : 1);
    ctx.fillStyle = box ? COLORS.box : img ? "#fff" : COLORS.placeholder;
    if (f.kind !== "image" || !img) ctx.fillRect(x, y, sw, sh);
    if (img) {
      // object-fit: cover, anchored to the top (matches the DOM layer).
      const scale = sw / imageW;
      const srcH = Math.min(imageH, sh / scale);
      ctx.drawImage(img, 0, 0, imageW, srcH, x, y, sw, srcH * scale);
    }
    ctx.globalAlpha = 1;
    const ring = selected.has(f.id) ? COLORS.select : peers.get(f.id);
    if (selected.has(f.id)) {
      // Two tones, like .frame.selected: a canvas-colored gap, then the outer ring, so it reads on any design.
      ctx.lineWidth = 1;
      ctx.strokeStyle = COLORS.canvas;
      ctx.strokeRect(x - 0.5, y - 0.5, sw + 1, sh + 1);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = COLORS.select;
      ctx.strokeRect(x - 1.75, y - 1.75, sw + 3.5, sh + 3.5);
    } else if (ring || !box || f.kind === "component") {
      // Components keep a tinted edge, so they read as definitions rather than screens at any zoom.
      ctx.strokeStyle = ring ?? (f.kind === "component" ? COLORS.componentEdge : COLORS.edge);
      ctx.lineWidth = ring ? 2 : 1;
      ctx.strokeRect(x - 0.5, y - 0.5, sw + 1, sh + 1);
    }
    if (!fx.separateTraces && fx.agent.has(f.id)) {
      if (fx.reducedMotion) traceRail(ctx, x, y, sw, sh, 0.6);
      else { sheen(ctx, x, y, sw, sh, fx.now, 1); trace(ctx, x, y, sw, sh, fx.now); }
    }
    const doneAt = fx.done.get(f.id);
    if (!fx.reducedMotion && doneAt !== undefined && fx.now - doneAt < SETTLE_MS) traceClose(ctx, x, y, sw, sh, fx.now, doneAt);
    const label = nodeLabel(f, catalogs, catalog.cells);
    if (label) {
      const color = selected.has(f.id) ? COLORS.select : f.kind === "component" ? COLORS.component : f.kind === "tokens" ? COLORS.tokens : null;
      // A label sits above its node while the gap holds it, then moves inside as a chip rather than disappearing.
      if (!f.parentId || labelsFit(catalogs.has(f.parentId) ? CATALOG_ROW_GAP : AUTO_ROW_GAP, cam.z)) {
        if (sw >= 60) {
          ctx.fillStyle = color ?? COLORS.label;
          ctx.fillText(fitLabel(ctx, label, sw), x, y - nodeBaseline);
        }
      } else labelChip(ctx, label, x, y, sw, color ?? COLORS.text);
    }
  }

  lastPainted.set(canvas, paintedNow);

  // Family names head their catalog block in the gutter, on the same line as the variant labels or table column
  // headers beside them, with the family's usage note under or after the name. Table row names sit in the gutter,
  // centred on their row; specimen tables also name their theme groups. Zoomed out, family names become chips.
  const roomy = labelsFit(CATALOG_ROW_GAP, cam.z);
  for (const { kind, text, x, y, w, note, noteBelow } of catalog.labels) {
    if (!roomy && kind !== "family") continue;
    if (kind !== "family" && !labelsFit(TABLE_HEAD, cam.z)) continue;
    const room = w * cam.z;
    const sx = x * cam.z + cam.x, sy = y * cam.z + cam.y;
    if (sy + LABEL_ROOM * 4 < top || sy - LABEL_ROOM > bottom || sx > right || sx + room < left) continue;
    if (!roomy) { ctx.font = LABEL_FONT.family; labelChip(ctx, text, sx, sy, room, COLORS.sectionText); continue; }
    if (room < (kind === "column" ? 32 : 48)) continue;
    ctx.font = kind === "family" || kind === "group" ? LABEL_FONT.family : LABEL_FONT.node;
    ctx.fillStyle = kind === "family" || kind === "group" ? COLORS.sectionText : COLORS.muted;
    if (kind !== "family") {
      ctx.textBaseline = "middle";
      ctx.fillText(fitLabel(ctx, text, room), sx, sy);
      ctx.textBaseline = "alphabetic";
      continue;
    }
    const name = fitLabel(ctx, text, room), baseline = sy - labelBaseline(ctx);
    ctx.fillText(name, sx, baseline);
    if (!note) continue;
    const nameWidth = ctx.measureText(name).width;
    ctx.font = LABEL_FONT.node;
    ctx.fillStyle = COLORS.muted;
    if (noteBelow) wrapText(ctx, note, room, 3).forEach((line, i) => ctx.fillText(line, sx, sy + 14 + i * 16));
    else if (room - nameWidth > 48) ctx.fillText(fitLabel(ctx, note, room - nameWidth - 12), sx + nameWidth + 12, baseline);
  }

  // Section titles last, so neighbouring sections' contents never cover them. A nested title the gap can't hold
  // moves inside its section; a section whose contents are too small to label counts them instead.
  ctx.font = LABEL_FONT.section;
  const sectionBaseline = labelBaseline(ctx);
  for (const { node: f, rect: r, screenWidth: sw } of sections) {
    if (sw < 80) continue;
    const x = r.x * cam.z + cam.x, y = r.y * cam.z + cam.y;
    if (outsidePaint(x, y, sw, r.h * cam.z)) continue;
    const contents = catalog.contents?.get(f.id);
    const title = contents && contents.width * cam.z < LABEL_CHIP_MIN ? `${f.name} · ${contents.count} ${contents.noun}` : f.name;
    const color = selected.has(f.id) ? COLORS.select : peers.get(f.id) ?? COLORS.sectionText;
    if (f.parentId && !labelsFit(AUTO_ROW_GAP, cam.z)) { labelChip(ctx, title, x, y, sw, color); ctx.font = LABEL_FONT.section; continue; }
    ctx.fillStyle = color;
    ctx.fillText(fitLabel(ctx, title, sw), x, y - sectionBaseline);
  }
  if (dirty) ctx.restore();
}

/** Narrowest on-screen node that still shows its own label, as a chip. */
const LABEL_CHIP_MIN = 28;

/** A label inside a node's top-left corner, on a dark scrim so it reads over any design. Draws in the current font. */
function labelChip(ctx: CanvasRenderingContext2D, label: string, x: number, y: number, width: number, color: string) {
  if (width < LABEL_CHIP_MIN) return;
  const text = fitLabel(ctx, label, width - 20);
  if (!text) return;
  const w = Math.min(width - 8, ctx.measureText(text).width + 12);
  ctx.fillStyle = COLORS.chip;
  ctx.beginPath();
  ctx.roundRect(Math.round(x + 4), Math.round(y + 4), Math.round(w), 18, 5);
  ctx.fill();
  ctx.strokeStyle = COLORS.chipEdge;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, Math.round(x + 10), Math.round(y + 13));
  ctx.textBaseline = "alphabetic";
}

/** Up to `max` lines of `text` that fit `width`, the last cut with an ellipsis. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number, max: number) {
  const lines: string[] = [];
  let line = "";
  const words = text.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i]!;
    if (ctx.measureText(next).width <= width || !line) { line = next; continue; }
    if (lines.length === max - 1) return [...lines, fitLabel(ctx, `${line} ${words.slice(i).join(" ")}`, width)];
    lines.push(line);
    line = words[i]!;
  }
  return line ? [...lines, fitLabel(ctx, line, width)] : lines;
}

// ---- agent "graphite trace" (canvas layer) ----------------------------------------
// Drawn in --trace (#ededed in .dark), the neutral light Graphite uses for an agent at work.
// The raster twin of .trace and .agent-sheen: a comet laps the edge while a sheen glides across the node,
// and finishing grows the tail into the full outline. Phases come from the shared clock, so a node keeps
// its place when it moves between layers.

const BLADE = "237,237,237";
const TRACE_GAP = 4;
/** Comet dashes as [length, alpha], all ending at the head (fractions of the perimeter). Mirrors .trace-tail/-body/-head. */
const COMET_TAIL = 0.2;
const COMET_HEAD = 0.03;
const COMET = [[COMET_TAIL, 0.22], [0.09, 0.55], [COMET_HEAD, 1]] as const;
/** Where the comet's tail starts at time t, as a fraction of the perimeter. */
const tailStart = (t: number) => tracePhase(t) + COMET_HEAD - COMET_TAIL;

/** Strokes the stretch of a rectangle's perimeter from `from` to `to`, clockwise from the top-left corner. */
function perimeter(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, from: number, to: number) {
  const total = 2 * (w + h);
  const at = (s: number): [number, number] => {
    let d = (s - Math.floor(s)) * total;
    if (d < w) return [x + d, y];
    if ((d -= w) < h) return [x + w, y + d];
    if ((d -= h) < w) return [x + w - d, y + h];
    return [x, y + h - (d - w)];
  };
  const corners = [0, w / total, (w + h) / total, (2 * w + h) / total];
  ctx.beginPath();
  ctx.moveTo(...at(from));
  for (let lap = Math.floor(from); lap <= Math.floor(to); lap++) {
    for (const c of corners) if (lap + c > from && lap + c < to) ctx.lineTo(...at(lap + c));
  }
  ctx.lineTo(...at(to));
  ctx.stroke();
}

function traceRail(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, alpha: number) {
  ctx.strokeStyle = `rgba(${BLADE},${alpha})`;
  ctx.lineWidth = 1;
  ctx.strokeRect(x - TRACE_GAP, y - TRACE_GAP, w + TRACE_GAP * 2, h + TRACE_GAP * 2);
}

function comet(ctx: CanvasRenderingContext2D, draw: () => void) {
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = `rgba(${BLADE},0.7)`;
  ctx.shadowBlur = 3;
  draw();
  ctx.restore();
}

function trace(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, now: number) {
  traceRail(ctx, x, y, w, h, 0.22);
  const head = tracePhase(now) + COMET_HEAD, g = TRACE_GAP;
  comet(ctx, () => {
    for (const [len, alpha] of COMET) {
      ctx.strokeStyle = `rgba(${BLADE},${alpha})`;
      perimeter(ctx, x - g, y - g, w + g * 2, h + g * 2, head - len, head);
    }
  });
}

function traceClose(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, now: number, doneAt: number) {
  const t = now - doneAt, e = 1 - (1 - Math.min(1, t / CLOSE_MS)) ** 3;
  const alpha = t < CLOSE_MS ? 0.4 + 0.6 * e : Math.max(0, 1 - (t - CLOSE_MS) / (SETTLE_MS - CLOSE_MS));
  const start = tailStart(doneAt), g = TRACE_GAP;
  sheen(ctx, x, y, w, h, now, Math.max(0, 1 - t / (SETTLE_MS - CLOSE_MS)));
  comet(ctx, () => {
    ctx.strokeStyle = `rgba(${BLADE},${alpha})`;
    perimeter(ctx, x - g, y - g, w + g * 2, h + g * 2, start, start + COMET_TAIL + (1 - COMET_TAIL) * e);
  });
}

function sheenCenter(now: number) {
  const phase = (now % SHEEN_MS) / SHEEN_MS;
  return 0.5 - 1.4 * Math.cos(Math.PI * phase);
}

/** Mirrors .agent-sheen: a 100° band over a 300%-wide background, eased from position 120% to -20%. */
function sheen(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, now: number, alpha: number) {
  if (alpha <= 0) return;
  const cx = x + w * sheenCenter(now), cy = y + h / 2;
  const dx = Math.sin((100 * Math.PI) / 180) * w * 0.3, dy = -Math.cos((100 * Math.PI) / 180) * w * 0.3;
  const band = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  band.addColorStop(0, "rgba(255,255,255,0)");
  band.addColorStop(0.4, "rgba(255,255,255,0.1)");
  band.addColorStop(0.5, "rgba(255,255,255,0.18)");
  band.addColorStop(0.6, "rgba(255,255,255,0.1)");
  band.addColorStop(1, "rgba(255,255,255,0)");
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "lighter";
  ctx.fillStyle = band;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

/** Repaint only moving traces while their previews, labels and sections stay still.
 * Large or transient regions keep using the clipped main surface. */
function traceOverlay(host: HTMLDivElement, region: NonNullable<ReturnType<typeof animatedRegion>>,
  size: { w: number; h: number }, cam: Cam, items: ProjectedNode[], room: Room) {
  const dpr = devicePixelRatio;
  const left = Math.max(0, Math.floor(region.left)), top = Math.max(0, Math.floor(region.top));
  const w = Math.min(size.w, Math.ceil(region.right)) - left;
  const h = Math.min(size.h, Math.ceil(region.bottom)) - top;
  if (w <= 0 || h <= 0 || Math.ceil(w * dpr) * Math.ceil(h * dpr) > 1024 * 1024) return null;
  const rects: Rect[] = [];
  const now = performance.now();
  for (const { node, rect, screenWidth, visibleArea } of items) {
    if (!visibleArea) continue;
    if (now - (room.appeared.get(node.id) ?? -Infinity) < MATERIALIZE_MS ||
        now - (room.agentDone.get(node.id) ?? -Infinity) < SETTLE_MS) return null;
    if (room.agentActivity.has(node.id)) rects.push({
      x: rect.x * cam.z + cam.x - left, y: rect.y * cam.z + cam.y - top, w: screenWidth, h: rect.h * cam.z,
    });
  }
  if (!rects.length) return null;
  function surface() {
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(w * dpr);
    canvas.height = Math.ceil(h * dpr);
    Object.assign(canvas.style, { position: "absolute", left: left + "px", top: top + "px", width: w + "px", height: h + "px" });
    return canvas;
  }
  let canvas = surface();
  let ctx = canvas.getContext("2d");
  if (!ctx) return null;
  host.replaceChildren(canvas);
  const controller = new AbortController();
  const { signal } = controller;
  let gpu: ((phase: number, shine: number) => void) | undefined;
  const fallback = () => {
    if (signal.aborted) return;
    controller.abort();
    if (!gpu) return;
    gpu = undefined;
    canvas = surface();
    ctx = canvas.getContext("2d");
    host.replaceChildren(canvas);
  };
  // Wait for the view to stabilize. Avoid device setup for a short gesture or a single edit.
  const timer = rects.length >= 8 && navigator.gpu ? setTimeout(async () => {
    try {
      const { createGpuTraces } = await import("./gpu-traces");
      if (signal.aborted) return;
      const next = surface();
      const draw = await createGpuTraces(next, rects, { w, h }, signal, fallback);
      if (!draw || signal.aborted) return;
      const time = performance.now();
      draw(tracePhase(time), sheenCenter(time));
      gpu = draw;
      host.replaceChildren(next);
      canvas.width = canvas.height = 0;
      ctx = null;
      canvas = next;
    } catch { fallback(); }
  }, 250) : undefined;
  return {
    draw(time: number) {
      if (gpu) {
        try { gpu(tracePhase(time), sheenCenter(time)); return; }
        catch { fallback(); }
      }
      if (!ctx) return;
      ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const r of rects) {
        sheen(ctx, r.x, r.y, r.w, r.h, time, 1);
        trace(ctx, r.x, r.y, r.w, r.h, time);
      }
    },
    dispose() {
      clearTimeout(timer);
      controller.abort();
      host.replaceChildren();
      canvas.width = canvas.height = 0;
    },
  };
}
