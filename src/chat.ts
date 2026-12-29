import { useEffect, useRef, useState } from "react";
import { toast } from "./toast";
import { providers, hasSource, maxTargets, type Provider, type Target } from "../shared/agent";
import { childrenOf } from "../shared/layout";
import type { CanvasNode, CommentAnchor, Page } from "../shared/types";
import { exploreLayouts, type Review } from "./ExploreLayouts";
import type { Layout } from "../shared/layout-exploration";
import { api } from "./api";
import type { Room } from "./room";

export type ChatContext = {
  fileId: string;
  page: Page;
  selection: CanvasNode[];
  focus: (ids: string[]) => void;
};

type Scope = { explore?: boolean; label: string; targets: Target[]; error: string | null };
export function chatScope(
  room: Room,
  context: ChatContext,
  anchor?: CommentAnchor,
  explore = false,
): Scope {
  const { page, selection } = context;
  const pinned = anchor?.nodeId ? room.nodes.get(anchor.nodeId) : undefined;
  const selected = pinned ? [pinned] : anchor && !anchor.unpinned ? [] : selection;

  if (explore) return layoutScope(selected, !!anchor?.nodeId && !pinned);

  return ordinaryScope(room, page, selected);
}

function layoutScope(selected: CanvasNode[], missingPin: boolean): Scope {
  const target = selected[0];
  const invalid = selected.length > 1 || (target && target.kind !== "frame") || missingPin;

  return {
    explore: true,
    label: target ? target.name : "New frame",
    targets: !invalid && target ? [{ id: target.id, rev: target.rev }] : [],
    error: invalid ? "Select one frame or clear the selection." : null,
  };
}

function ordinaryScope(room: Room, page: Page, selected: CanvasNode[]): Scope {
  const targets = editableNodes(room.pageNodes(page.id), selected);
  const label =
    selected.length === 1
      ? selected[0]!.name
      : selected.length
        ? `${selected.length} selected`
        : page.name;
  const error =
    selected.length && (!targets.length || selected.some((n) => n.kind === "image"))
      ? "Select a frame, component or token sheet."
      : targets.length > maxTargets
        ? `Select up to ${maxTargets} designs to continue.`
        : null;

  return {
    label,
    targets: targets.slice(0, maxTargets).map(({ id, rev }) => ({ id, rev })),
    error,
  };
}

function editableNodes(pageNodes: CanvasNode[], selected: CanvasNode[]) {
  if (!selected.length) return pageNodes.filter((n) => hasSource(n.kind));

  const included = new Set(selected);

  if (selected.some((n) => n.kind === "section")) {
    const children = childrenOf(pageNodes);

    for (const n of included) {
      for (const child of children.get(n.id) ?? []) included.add(child);
    }
  }

  return [...included].filter((n) => hasSource(n.kind));
}

type Attempt = { id: string; revision: number };
type Failure = Attempt & { message: string; explore?: boolean };

type ChatResult = {
  created: string[];
  imagesSkipped?: boolean;
  layout?: Layout;
  screenshot?: string;
  draft?: object;
};
type Inspection = Attempt & Pick<ChatResult, "screenshot" | "draft" | "layout">;

type Chat = {
  exploring: boolean;
  toggleExplore: () => void;
  review: Review | null;
  inspection: Inspection | null;
  included: string[];
  include: (ids: string[]) => void;
  provider: Provider;
  pending: string | null;
  failure: Failure | null;
  choose: (next: Provider) => void;
  run: (thread: Attempt, scope: Scope) => Promise<void>;
  stop: () => void;
};
export function useChat(context: ChatContext | undefined, draft: string): Chat {
  const [references, setReferences] = useState<{ draft: string; ids: string[] }>({
    draft,
    ids: [],
  });
  const included = references.draft === draft ? references.ids : [];
  const [provider, setProvider] = useState<Provider>(() =>
    localStorage.getItem("sharpner:provider") === "claude" ? "claude" : "codex",
  );
  const [exploreDraft, setExploreDraft] = useState<string | null>(null);
  const exploring = exploreDraft === draft;
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const request = useRef<AbortController | null>(null);
  const current = useRef(context);

  current.current = context;
  useEffect(() => () => request.current?.abort(), []);

  const run = async ({ id, revision }: Attempt, scope: Scope) => {
    if (!context || request.current || scope.error) return;

    const controller = new AbortController();

    request.current = controller;
    setReferences({ draft: id, ids: included });
    setExploreDraft(scope.explore ? id : null);
    setPending(id);
    setFailure(null);
    const { fileId, page } = context;

    try {
      const json = {
        fileId,
        pageId: page.id,
        threadId: id,
        revision,
        targets: scope.targets,
        provider,
        referenceIds: included,
      };
      const result: ChatResult | null = scope.explore
        ? await exploreLayouts(json, controller.signal, setReview)
        : await api<ChatResult>("/agent/chat", { method: "POST", signal: controller.signal, json });

      setExploreDraft(null);

      if (!result) return;

      setInspection({
        id,
        revision: revision + 1,
        layout: result.layout,
        screenshot: result.screenshot,
        draft: result.draft,
      });
      setReferences({ draft: id, ids: [] });

      if (result.imagesSkipped)
        toast(`${providers[provider]} accepts text only. Screenshots were skipped.`);

      focusCreated(current.current, page.id, result.created);
    } catch (e) {
      setFailure({
        id,
        revision,
        explore: scope.explore,
        message: controller.signal.aborted ? "Stopped." : (e as Error).message,
      });
    } finally {
      request.current = null;
      setPending(null);
    }
  };

  return {
    exploring,
    toggleExplore: () => setExploreDraft(exploring ? null : draft),
    review,
    provider,
    included,
    include: (ids) => setReferences({ draft, ids }),
    pending,
    failure,
    inspection,
    choose: (next: Provider) => {
      setProvider(next);
      localStorage.setItem("sharpner:provider", next);
    },
    run,
    stop: () => request.current?.abort(),
  };
}

function focusCreated(context: ChatContext | undefined, pageId: string, created: string[]): void {
  if (created.length && context?.page.id === pageId && !context.selection.length)
    context.focus(created);
}
