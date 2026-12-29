import type { WidthCheck } from "../shared/frame-review";
import { scopeDesign } from "../shared/component-scope";
import { selectThumbnail } from "../shared/thumbnails";
import { reloadIfStale } from "./stale-build";
import { layoutHeight } from "../shared/layout";
import { api, HttpError } from "./api";
import type { Approval } from "../shared/approvals";
import { PRESENCE_REPEAT_MS } from "../shared/presence";
import {
  componentTag, mergeDesignSystems, emptyBrand,
  type CanvasNode, type ClientMsg, type ComponentDef, type CommentAnchor, type CommentDetail, type CommentThread, type MentionableMember, type DesignSystem, type LibraryInfo, type Page, type Peer, type Presence, type ServerMsg,
} from "../shared/types";

type Status = "connecting" | "open" | "offline" | "gone" | "denied";
type PageSnapshot = { nodes: CanvasNode[] };

/** How long after an agent's last touch a node still counts as being worked on. Agents edit in bursts. */
const AGENT_QUIET_MS = 6000;
const MAX_CACHED_SOURCES = 128;
const MAX_CACHED_SOURCE_BYTES = 8 * 1024 * 1024;
const SOURCE_BATCH_SIZE = 8;
const MAX_INFLIGHT_SOURCES = 16;
const isDesignNode = (node: CanvasNode) => node.kind === "component" || node.kind === "tokens";
const hasSource = (node: CanvasNode) => node.kind === "frame" || isDesignNode(node);

/**
 * Client-side mirror of a FileRoom. Holds page/node metadata for the whole file, loads node sources on
 * demand, applies local edits optimistically, and notifies React via `subscribe`.
 */
export class Room {
  pages: Page[] = [];
  nodes = new Map<string, CanvasNode>();
  peers = new Map<string, Peer>();
  comments = new Map<string, CommentThread>();
  /** Frame id -> its approval. Empty for public view links. */
  approvals = new Map<string, Approval>();
  reviews = new Map<string, { rev: number; checks: WidthCheck[] }>();
  library: LibraryInfo | null = null;
  /** Explicit workspace-card cover; null lets the server choose automatically. */
  coverNodeId: string | null = null;
  brand = emptyBrand();
  status: Status = "connecting";
  /** Node sources (HTML/CSS), tagged with the revision they belong to. */
  sources = new Map<string, { rev: number; source: string }>();
  /** Content heights reported by live iframes for auto-height nodes. */
  heights = new Map<string, number>();
  /** Nodes an agent is working on (id -> who, and until when we consider it active). */
  agentActivity = new Map<string, { name: string; until: number }>();
  /** Nodes an agent just finished with (id -> when), for the brief "settle" flash. */
  agentDone = new Map<string, number>();
  /** Nodes that appeared after load (id -> when), so they can materialize instead of popping in. */
  appeared = new Map<string, number>();
  version = 0;
  /** Geometry, page membership and measured heights; cursor traffic does not invalidate layout. */
  dataRevision = 0;
  /** Page and node metadata only. Live measurements leave selection intact. */
  metadataRevision = 0;
  /** Page details, section names and design counts used by the Pages panel. */
  pageListRevision = 0;
  /** Cached source contents; separate from geometry and presence. */
  sourceRevision = 0;
  /** Comment summaries change navigation bounds independently of node geometry and cursor traffic. */
  commentsRevision = 0;

  private ws: WebSocket | null = null;
  private listeners = new Set<() => void>();
  private documents = new Set<() => void>();
  private cursors = new Set<() => void>();
  private wanted = new Set<string>();
  private inflight = new Map<string, number>();
  private documentSources = new Map<"flow" | "inspect", string[]>();
  private visibleSources = new Set<string>();
  private designNodes = new Map<string, CanvasNode>();
  private tokenIds = new Set<string>();
  private componentIds = new WeakMap<ComponentDef, string>();
  private dependencies = new Map<string, string[]>();
  private pinned = new Set<string>();
  private reusable = new Map<string, number>();
  private reusableBytes = 0;
  private flushQueued = false;
  private interestsChanged = false;
  private pageCache = new Map<string, PageSnapshot>();
  private pageMembership = new Map<string, { orderById: Map<string, number>; needsSort: boolean }>();
  private nextNodeOrder = 0;
  private retry = 0;
  private presence: Presence = { pageId: null, selection: [], cursor: null };
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private reconnectCheck: AbortController | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private designCache: { revision: number; design: DesignSystem } | null = null;
  private designRevision = 0;
  /** Deleted threads cannot be resurrected by an older HTTP response arriving after realtime deletion. */
  private deletedComments = new Set<string>();

  /** `shareToken` opens the file read-only through a view link. */
  constructor(private fileId: string, private shareToken: string | null = null) {
    this.connect();
  }

  // ---- store plumbing ------------------------------------------------------

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  subscribeDocuments = (fn: () => void) => {
    this.documents.add(fn);
    return () => this.documents.delete(fn);
  };
  subscribeCursors = (fn: () => void) => {
    this.cursors.add(fn);
    return () => this.cursors.delete(fn);
  };

  private cursorVersion = 0;
  private pendingFrame = 0;
  private pendingDocuments = false;
  private pendingCursors = false;
  getEditorVersion = () => this.version;
  getCursorVersion = () => this.cursorVersion;
  private publish = () => {
    this.pendingFrame = 0;
    const documents = this.pendingDocuments, cursors = this.pendingCursors;
    this.pendingDocuments = this.pendingCursors = false;
    if (documents) for (const fn of this.documents) fn();
    if (cursors) for (const fn of this.cursors) fn();
  };
  private emit(change: "all" | "source" | "cursor" = "all") {
    if (change !== "source") {
      this.cursorVersion++;
      this.pendingCursors = true;
    }
    if (change !== "cursor") this.pendingDocuments = true;
    // Cursor samples never visit frame subscribers, and incoming HTML never visits the editor.
    if (change !== "all" && typeof requestAnimationFrame === "function") {
      if (!this.pendingFrame && (this.documents.size || this.cursors.size)) this.pendingFrame = requestAnimationFrame(this.publish);
      return;
    }
    if (change === "all") {
      this.version++;
      for (const fn of this.listeners) fn();
    }
    if (this.pendingFrame) cancelAnimationFrame(this.pendingFrame);
    this.publish();
  }

  /** Whether this room was connected before, and when the member last did something in it. */
  private opened = false;
  private usedAt = Date.now();

  /** All delayed work belongs to this room and stops when its editor closes. */
  private later(fn: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.closed) fn();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  // ---- connection ----------------------------------------------------------

  private connect() {
    if (this.closed) return;
    const path = this.shareToken ? `/api/shared/${this.shareToken}/ws` : `/api/files/${this.fileId}/ws${this.opened ? "?reconnect" : ""}`;
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`;
    const ws = (this.ws = new WebSocket(url));
    this.status = "connecting";
    ws.onopen = () => {
      this.retry = 0;
      this.opened = true;
      this.sendPresence();
      if (!this.shareToken) this.repeatPresence(ws);
    };
    ws.onmessage = (e) => {
      if (this.closed || this.ws !== ws) return;
      let message: ServerMsg;
      try { message = JSON.parse(e.data) as ServerMsg; }
      catch { this.status = "offline"; this.close(); this.emit(); return; }
      this.receive(message);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.inflight.clear();
      this.wanted.clear();
      this.peers.clear();
      this.status = e.code === 4404 ? "gone" : e.code === 4403 ? "denied" : "offline";
      this.emit();
      if (!this.closed && this.status !== "gone" && this.status !== "denied") this.retryConnection(ws);
    };
  }

  /** Tells the server this browser is still here; it drops one that stays silent. */
  private repeatPresence(ws: WebSocket) {
    this.later(() => {
      if (this.ws !== ws) return;
      this.sendPresence();
      this.repeatPresence(ws);
    }, PRESENCE_REPEAT_MS);
  }

  /** A rejected upgrade hides its HTTP status; check access before opening another socket. */
  private retryConnection(ws: WebSocket) {
    this.later(() => {
      const controller = new AbortController();
      this.reconnectCheck = controller;
      void api(this.shareToken ? `/shared/${this.shareToken}` : `/files/${this.fileId}`, { signal: controller.signal }).then(() => {
        if (!this.closed && this.ws === ws) this.connect();
      }).catch((error: unknown) => {
        if (this.closed || this.ws !== ws || controller.signal.aborted) return;
        if (error instanceof HttpError && error.status === 404) {
          this.status = this.shareToken ? "denied" : "gone";
          this.emit();
        } else if (!(error instanceof DOMException && error.name === "AbortError")) {
          this.retryConnection(ws);
        }
      }).finally(() => {
        if (this.reconnectCheck === controller) this.reconnectCheck = null;
      });
    }, Math.min(10_000, 500 * 2 ** this.retry++));
  }

  close() {
    this.closed = true;
    if (this.pendingFrame) cancelAnimationFrame(this.pendingFrame);
    this.pendingFrame = 0;
    this.reconnectCheck?.abort();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
  }

  private sendRaw(msg: ClientMsg) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private receive(msg: ServerMsg) {
    switch (msg.type) {
      case "init": {
        if (reloadIfStale(msg.build)) return;
        const previousNodes = this.nodes;
        this.status = "open";
        this.pages = msg.pages;
        this.nodes = new Map();
        this.designNodes.clear();
        this.tokenIds.clear();
        this.pageCache.clear();
        this.pageMembership.clear();
        this.nextNodeOrder = 0;
        for (const node of msg.nodes) {
          const selected = selectThumbnail(node);
          this.nodes.set(node.id, selected);
          this.addPageNode(node, this.nextNodeOrder++);
          let page = this.pageCache.get(node.pageId);
          if (!page) this.pageCache.set(node.pageId, page = { nodes: [] });
          page.nodes.push(selected);
          if (isDesignNode(node)) this.designNodes.set(node.id, node);
          if (node.kind === "tokens") this.tokenIds.add(node.id);
        }
        this.peers = new Map(msg.peers.map((p) => [p.cid, p]));
        const comments = new Map((msg.comments ?? []).map((t) => [t.id, t]));
        for (const id of this.comments.keys()) if (!comments.has(id)) this.deletedComments.add(id);
        this.comments = comments;
        this.commentsRevision++;
        this.approvals = new Map((msg.approvals ?? []).map((a) => [a.nodeId, a]));
        this.library = msg.library;
        this.coverNodeId = msg.coverNodeId ?? null;
        this.brand = msg.brand ?? emptyBrand();
        this.designRevision++;
        this.dataRevision++;
        this.metadataRevision++;
        this.pageListRevision++;
        this.inflight.clear();
        this.wanted.clear();
        for (const [id, cached] of this.sources) {
          const node = this.nodes.get(id);
          if (!node || !hasSource(node) || node.rev !== cached.rev) this.forgetSource(id);
        }
        for (const id of this.heights.keys()) {
          if (!this.nodes.has(id) || previousNodes.get(id)?.rev !== this.nodes.get(id)?.rev
            || previousNodes.get(id)?.thumbTheme !== this.nodes.get(id)?.thumbTheme) this.heights.delete(id);
        }
        for (const id of this.visibleSources) if (!this.nodes.has(id)) this.visibleSources.delete(id);
        this.scheduleFlush(true);
        break;
      }
      case "sync": {
        if (msg.coverNodeId !== undefined) this.coverNodeId = msg.coverNodeId;
        if (msg.brand !== undefined) this.brand = msg.brand;
        let pageListChanged = !!(msg.pages?.length || msg.pageDels?.length);
        if (msg.pages) for (const p of msg.pages) this.upsertPage({ ...p, kind: p.kind ?? "canvas" });
        if (msg.pageDels) for (const pageId of msg.pageDels) this.forgetPage(pageId);
        if (msg.nodeDels) for (const id of msg.nodeDels) {
          if (this.forgetNode(id)) pageListChanged = true;
        }
        const added: string[] = [];
        const updatedPages = new Set<string>();
        for (const n of msg.nodes ?? []) {
          const previous = this.nodes.get(n.id);
          if (!previous) added.push(n.id);
          if (!previous || previous.pageId !== n.pageId || previous.kind !== n.kind ||
            (n.kind === "section" && previous.name !== n.name)) pageListChanged = true;
          // The previous source keeps live previews on screen until the new revision arrives; unmounting
          // them would flash the outdated thumbnail underneath. reconcileSources refetches by revision.
          if (previous && (previous.rev !== n.rev || n.thumbRev === n.rev && (previous.thumbHi !== n.thumbHi || previous.thumbTheme !== n.thumbTheme))) this.heights.delete(n.id);
          if (previous?.pageId === n.pageId) updatedPages.add(n.pageId);
          else {
            // A move retains the node's insertion order in the file.
            const order = previous ? this.removePageNode(previous) : this.nextNodeOrder++;
            this.addPageNode(n, order, !!previous);
            this.pageCache.delete(n.pageId);
          }
          this.nodes.set(n.id, selectThumbnail(n));
          this.updateDesignNode(n);
        }
        // Revisions and preview updates keep membership and order. Only visit
        // the affected pages once, even when the server replaces many previews.
        for (const id of updatedPages) {
          const page = this.pageCache.get(id);
          if (page) this.pageCache.set(id, { nodes: page.nodes.map((node) => this.nodes.get(node.id)!) });
        }
        if (added.length) {
          const now = performance.now();
          for (const id of added) this.appeared.set(id, now);
          this.later(() => {
            for (const id of added) if (this.appeared.get(id) === now) this.appeared.delete(id);
            this.emit();
          }, 1500);
        }
        if (msg.by?.agent && msg.nodes?.length) this.markAgent(msg.nodes.map((n) => n.id), msg.by.name);
        if (msg.pages?.length || msg.pageDels?.length || msg.nodes?.length || msg.nodeDels?.length) {
          this.dataRevision++;
          this.metadataRevision++;
        }
        if (pageListChanged) this.pageListRevision++;
        this.scheduleFlush(true);
        break;
      }
      case "source":
        for (const item of msg.items) {
          this.inflight.delete(item.id);
          const node = this.nodes.get(item.id);
          // A queued response can arrive after a newer edit or deletion.
          if (!node || !hasSource(node)) continue;
          if (node.rev !== item.rev) {
            if (this.pinned.has(item.id) && this.sources.get(item.id)?.rev !== node.rev) this.wanted.add(item.id);
            continue;
          }
          this.forgetSource(item.id);
          this.sources.set(item.id, { rev: item.rev, source: item.source });
          this.sourceRevision++;
          if (isDesignNode(node)) this.designRevision++;
          if (node.kind !== "tokens") {
            const bytes = item.source.length * 2;
            this.reusable.set(item.id, bytes);
            this.reusableBytes += bytes;
          }
        }
        // The frame HTML is already the input to scopeDesign. Start its definition
        // requests before the next paint. FrameNode reuses the same memoized scope.
        for (const { id, rev, source } of msg.items) {
          if (!this.visibleSources.has(id)) continue;
          const node = this.nodes.get(id);
          if (node?.kind !== "frame" || node.rev !== rev) continue;
          const scope = scopeDesign(source, this.design());
          this.needComponents(id, this.requirements(scope).ids);
        }
        if (this.interestsChanged) this.reconcileSources();
        else this.trimSources();
        this.scheduleFlush();
        return this.emit("source");
      case "activity":
        this.markAgent(msg.ids, msg.by.name);
        break;
      case "library":
        this.library = msg.library;
        this.designRevision++;
        break;
      case "peer": {
        const peer = msg.peer, prev = this.peers.get(peer.cid);
        this.peers.set(peer.cid, peer);
        if (prev && prev.id === peer.id && prev.pageId === peer.pageId && prev.name === peer.name &&
            prev.avatar === peer.avatar && prev.agent === peer.agent && prev.selection.length === peer.selection.length &&
            prev.selection.every((id, i) => id === peer.selection[i])) return this.emit("cursor");
        break;
      }
      case "peer.leave":
        this.peers.delete(msg.cid);
        break;
      case "approvals":
        for (const id of msg.deleted ?? []) this.approvals.delete(id);
        for (const approval of msg.approvals) this.approvals.set(approval.nodeId, approval);
        break;
      case "comments":
        for (const thread of msg.threads) this.upsertComment(thread);
        for (const id of msg.deleted ?? []) {
          if (this.comments.delete(id)) this.commentsRevision++;
          this.deletedComments.add(id);
        }
        break;
    }
    this.emit();
  }

  /** An agent touched a node: keep it "working" until it has been quiet for a few seconds, then settle. */
  private markAgent(ids: string[], name: string) {
    // All nodes in an edit share a clock and a single pair of expiry notifications.
    const activity = { name, until: Date.now() + AGENT_QUIET_MS };
    for (const id of ids) {
      this.agentActivity.set(id, activity);
      this.agentDone.delete(id);
    }
    this.later(() => {
      const finished = ids.filter((id) => this.agentActivity.get(id) === activity);
      if (!finished.length) return;
      const now = performance.now();
      for (const id of finished) {
        this.agentActivity.delete(id);
        this.agentDone.set(id, now);
      }
      this.emit();
      this.later(() => {
        for (const id of finished) if (this.agentDone.get(id) === now) this.agentDone.delete(id);
        this.emit();
      }, 900);
    }, AGENT_QUIET_MS + 50);
  }

  // ---- sources & design system --------------------------------------------

  /** Pin only live documents, their dependencies and the file's token sheets. */
  needSources(ids: string[]) {
    this.visibleSources = new Set(ids.filter((id) => {
      const node = this.nodes.get(id);
      return node && hasSource(node);
    }));
    this.scheduleFlush(true);
  }

  /** A scope includes unresolved tags. As definitions arrive, the same scope walk
   * discovers nested dependencies, including references from library components. */
  requirements(scope: DesignSystem) {
    const ids: string[] = [];
    let ready = true;
    for (const component of scope.components) {
      const id = this.componentIds.get(component);
      if (!id) continue;
      ids.push(id);
      if (this.sources.get(id)?.rev !== this.nodes.get(id)?.rev) ready = false;
    }
    for (const id of this.tokenIds) if (this.sources.get(id)?.rev !== this.nodes.get(id)?.rev) ready = false;
    return { ids, ready };
  }

  needComponents(owner: string, ids: string[]) {
    const previous = this.dependencies.get(owner);
    if (ids.length) {
      if (previous?.length === ids.length && ids.every((id, i) => previous[i] === id)) return;
      this.dependencies.set(owner, ids);
    } else if (!this.dependencies.delete(owner)) return;
    this.scheduleFlush(true);
  }

  /** Inspect and flow playback can mount a frame outside the canvas viewport. */
  needDocument(owner: "flow" | "inspect", ids: string[]) {
    if (ids.length) this.documentSources.set(owner, ids);
    else this.documentSources.delete(owner);
    this.scheduleFlush(true);
  }

  private reconcileSources() {
    this.interestsChanged = false;
    const needed = new Set(this.tokenIds);
    for (const ids of this.documentSources.values()) for (const id of ids) needed.add(id);
    for (const id of this.visibleSources) {
      needed.add(id);
      for (const child of this.dependencies.get(id) ?? []) if (this.designNodes.has(child)) needed.add(child);
    }
    this.pinned = needed;
    this.wanted.clear();
    for (const id of needed) {
      const node = this.nodes.get(id);
      if (!node || !hasSource(node)) continue;
      const bytes = this.reusable.get(id);
      if (bytes !== undefined) {
        this.reusable.delete(id);
        this.reusable.set(id, bytes);
      }
      if (!this.inflight.has(id) && this.sources.get(id)?.rev !== node.rev) this.wanted.add(id);
    }
    this.trimSources();
  }

  // Commit a whole viewport together. A component moving between frames must
  // stay pinned until all of their layout effects have declared the next set.
  private scheduleFlush(interestsChanged = false) {
    this.interestsChanged ||= interestsChanged;
    if (this.flushQueued || this.closed) return;
    if (!this.interestsChanged && (!this.wanted.size || this.inflight.size >= MAX_INFLIGHT_SOURCES)) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      if (this.closed) return;
      if (this.interestsChanged) this.reconcileSources();
      this.flush();
    });
  }

  private flush() {
    if (this.closed || this.status !== "open" || this.ws?.readyState !== WebSocket.OPEN) return;
    const available = Math.max(0, MAX_INFLIGHT_SOURCES - this.inflight.size);
    if (!available) return;
    const ids: string[] = [];
    for (const id of this.wanted) {
      const node = this.nodes.get(id);
      if (node && hasSource(node) && !this.inflight.has(id) && this.sources.get(id)?.rev !== node.rev) ids.push(id);
      if (ids.length === available) break;
    }
    for (let i = 0; i < ids.length; i += SOURCE_BATCH_SIZE) {
      const batch = ids.slice(i, i + SOURCE_BATCH_SIZE);
      for (const id of batch) {
        this.wanted.delete(id);
        this.inflight.set(id, this.nodes.get(id)!.rev);
      }
      this.sendRaw({ type: "source", ids: batch });
    }
  }

  private forgetSource(id: string) {
    const bytes = this.reusable.get(id);
    if (bytes !== undefined) {
      this.reusableBytes -= bytes;
      this.reusable.delete(id);
    }
    if (this.sources.delete(id)) {
      this.sourceRevision++;
      if (this.designNodes.has(id)) {
        this.designRevision++;
        this.designCache = null;
      }
    }
  }

  private trimSources() {
    // Offscreen screens and components share the reusable budget. Never evict
    // the dependencies of a mounted document, even when it alone exceeds the budget.
    for (const [id] of this.reusable) {
      if (this.reusable.size <= MAX_CACHED_SOURCES && this.reusableBytes <= MAX_CACHED_SOURCE_BYTES) break;
      if (!this.pinned.has(id)) this.forgetSource(id);
    }
  }

  private updateDesignNode(node: CanvasNode) {
    const previous = this.designNodes.get(node.id);
    if (node.kind === "tokens") this.tokenIds.add(node.id);
    else this.tokenIds.delete(node.id);
    if (isDesignNode(node)) {
      this.designNodes.set(node.id, node);
      if (!previous || previous.kind !== node.kind || previous.name !== node.name || previous.rev !== node.rev) this.designRevision++;
    } else if (this.designNodes.delete(node.id)) this.designRevision++;
  }

  private addPageNode(node: CanvasNode, order: number, moved = false) {
    let page = this.pageMembership.get(node.pageId);
    if (!page) this.pageMembership.set(node.pageId, page = { orderById: new Map(), needsSort: false });
    page.needsSort ||= moved && page.orderById.size > 0;
    page.orderById.set(node.id, order);
  }

  private removePageNode(node: CanvasNode) {
    const { orderById } = this.pageMembership.get(node.pageId)!;
    const order = orderById.get(node.id)!;
    orderById.delete(node.id);
    if (!orderById.size) this.pageMembership.delete(node.pageId);
    this.pageCache.delete(node.pageId);
    return order;
  }

  private forgetNode(id: string) {
    if (this.coverNodeId === id) this.coverNodeId = null;
    const node = this.nodes.get(id);
    if (node) this.removePageNode(node);
    this.nodes.delete(id);
    this.forgetSource(id);
    this.heights.delete(id);
    this.visibleSources.delete(id);
    this.dependencies.delete(id);
    this.tokenIds.delete(id);
    this.wanted.delete(id);
    this.inflight.delete(id);
    this.agentActivity.delete(id);
    this.agentDone.delete(id);
    this.appeared.delete(id);
    this.approvals.delete(id);
    this.reviews.delete(id);
    if (this.designNodes.delete(id)) this.designRevision++;
    return !!node;
  }

  private forgetPage(pageId: string) {
    this.pages = this.pages.filter((page) => page.id !== pageId);
    for (const id of this.pageMembership.get(pageId)?.orderById.keys() ?? []) this.forgetNode(id);
    this.pageCache.delete(pageId);
  }

  /** What live frames render with: the library's design system overridden by this file's (stable object until it changes). */
  design(): DesignSystem {
    if (this.designCache?.revision === this.designRevision) return this.designCache.design;
    const own = [...this.designNodes.values()];
    const src = (n: CanvasNode) => this.sources.get(n.id)?.source;
    const design = mergeDesignSystems(this.library?.design, {
      tokens: own.filter((n) => n.kind === "tokens").map(src).filter(Boolean).join("\n"),
      // Even an unloaded local definition shadows a library definition of the same name.
      components: own.filter((n) => n.kind === "component").map((n) => {
        const definition = { tag: componentTag(n.name), html: src(n) ?? "" };
        this.componentIds.set(definition, n.id);
        return definition;
      }),
    });
    this.designCache = { revision: this.designRevision, design };
    return design;
  }

  setHeight(id: string, h: number) {
    this.setHeights([[id, h]]);
  }

  setHeights(measurements: Iterable<[string, number]>) {
    const changed = new Set<string>();
    for (const [id, h] of measurements) {
      const node = this.nodes.get(id);
      if (!node || this.heights.get(id) === h || !Number.isFinite(h) || h <= 0) continue;
      const previous = this.heightOf(node);
      this.heights.set(id, h);
      if (this.heightOf(node) !== previous) changed.add(node.pageId);
    }
    if (!changed.size) return;
    for (const id of changed) {
      const page = this.pageCache.get(id);
      if (page) this.pageCache.set(id, { nodes: page.nodes });
    }
    this.dataRevision++;
    this.emit();
  }

  // ---- edits (optimistic) --------------------------------------------------

  private upsertComment(thread: CommentThread) {
    if (this.deletedComments.has(thread.id)) return;
    if ((this.comments.get(thread.id)?.revision ?? 0) > thread.revision) return;
    const { messages: _messages, ...summary } = thread as CommentDetail;
    this.comments.set(thread.id, summary);
    this.commentsRevision++;
  }

  getComment(id: string, signal?: AbortSignal) {
    return api<CommentDetail>(`/files/${this.fileId}/comments/${id}`, { signal });
  }

  async createComment(anchor: CommentAnchor, body: string, mentions: string[] = []) {
    return this.writeComment("", "POST", { anchor, body, ...(mentions.length ? { mentions } : {}) });
  }

  async replyComment(id: string, body: string, mentions: string[] = []) {
    return this.writeComment(`/${id}/replies`, "POST", { body, ...(mentions.length ? { mentions } : {}) });
  }

  private memberList: Promise<MentionableMember[]> | null = null;
  /** Workspace members a comment can tag, fetched once per open file; a failed fetch is retried next time. */
  members() {
    if (this.shareToken) return Promise.resolve([]);
    this.memberList ??= api<{ members: MentionableMember[] }>(`/files/${this.fileId}/members`).then((r) => r.members)
      .catch((error: unknown) => { this.memberList = null; throw error; });
    return this.memberList;
  }

  /** Deletes a thread with its replies. The server checks that the member may (see mayDeleteThread). */
  async deleteComment(id: string) {
    if (this.shareToken || this.status !== "open" || this.closed) throw new Error("Reconnect to the file before deleting comments");
    await api(`/files/${this.fileId}/comments/${id}`, { method: "DELETE" });
    if (this.closed) return;
    if (this.comments.delete(id)) this.commentsRevision++;
    this.deletedComments.add(id);
    this.emit();
  }

  async deleteReply(id: string, messageId: string) {
    return this.writeComment(`/${id}/messages/${messageId}`, "DELETE", undefined);
  }

  async resolveComment(id: string, resolved: boolean) {
    return this.writeComment(`/${id}`, "PATCH", { resolved });
  }

  private async writeComment(path: string, method: string, json: unknown) {
    if (this.shareToken || this.status !== "open" || this.closed) throw new Error("Reconnect to the file before posting comments");
    const thread = await api<CommentDetail>(`/files/${this.fileId}/comments${path}`, { method, json });
    if (!this.closed) { this.upsertComment(thread); this.emit(); }
    return thread;
  }

  /** Approves a frame as this member, or withdraws its approval. The broadcast updates every member's editor. */
  async approve(nodeId: string, approved: boolean) {
    if (this.shareToken || this.status !== "open" || this.closed) throw new Error("Reconnect to the file before approving designs");
    const sent = Date.now();
    const { approval } = await api<{ approval: Approval | null }>(`/files/${this.fileId}/nodes/${nodeId}/approval`, { method: "PATCH", json: { approved } });
    // The broadcast usually lands first; a late response must not undo an approval someone made after it.
    const current = this.approvals.get(nodeId);
    if (!this.closed && this.nodes.has(nodeId)) {
      if (approval && (!current || current.approvedAt <= approval.approvedAt)) this.approvals.set(nodeId, approval);
      else if (!approval && current && current.approvedAt < sent) this.approvals.delete(nodeId);
      this.emit();
    }
    return approval;
  }

  private upsertPage(p: Page) {
    const i = this.pages.findIndex((x) => x.id === p.id);
    // A put without a description keeps the current one, as on the server.
    if (i >= 0) this.pages[i] = { ...this.pages[i], ...p };
    else this.pages.push(p);
    this.pages = [...this.pages].sort((a, b) => a.sort - b.sort);
  }

  // ---- presence --------------------------------------------------------------

  private sendPresence() {
    this.sendRaw({ type: "presence", presence: this.presence, idleMs: Date.now() - this.usedAt });
  }

  setPresence(patch: Partial<Presence>) {
    this.presence = { ...this.presence, ...patch };
    this.usedAt = Date.now();
    if (this.presenceTimer) return;
    this.presenceTimer = this.later(() => {
      this.presenceTimer = null;
      this.sendPresence();
    }, 40);
  }

  // ---- helpers ---------------------------------------------------------------

  pageNodes(pageId: string) {
    return this.pageSnapshot(pageId).nodes;
  }

  /** Replaced when a page's node metadata or live measurements change. */
  pageSnapshot(pageId: string): PageSnapshot {
    const cached = this.pageCache.get(pageId);
    if (cached) return cached;
    const members = this.pageMembership.get(pageId);
    if (members?.needsSort) {
      members.orderById = new Map([...members.orderById].sort((a, b) => a[1] - b[1]));
      members.needsSort = false;
    }
    const page = { nodes: Array.from(members?.orderById.keys() ?? [], (id) => this.nodes.get(id)!) };
    this.pageCache.set(pageId, page);
    return page;
  }

  heightOf(n: CanvasNode) {
    return layoutHeight(n, this.heights);
  }
}
