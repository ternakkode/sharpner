import { exploreLayouts, type Review } from "./ExploreLayouts";
import type { Layout } from "../shared/layout-exploration";
import { useEffect, useRef, useState } from "react";
import { toast } from "./toast";
import {
  providers,
  hasSource,
  maxTargets,
  type Provider,
  type Target,
  type AgentSettings,
  type ChatSettings,
} from "../shared/agent";
import type { ElementTarget } from "../shared/chat-schema";
import type { FrameState } from "../shared/frame-review";
import { childrenOf } from "../shared/layout";
import type { CanvasNode, CommentAnchor, Page } from "../shared/types";
import { api } from "./api";
import type { Room } from "./room";

export type Inspection = { session: CanvasNode; stage: HTMLElement; close: () => void };
export type Picked = { session: CanvasNode; rev: number; target: ElementTarget; label: string };
export type ChatContext = {
  inspect?: Inspection;
  fileId: string;
  page: Page;
  selection: CanvasNode[];
  focus: (ids: string[]) => void;
};

type Scope = {
  explore?: boolean;
  state?: FrameState;
  element?: ElementTarget;
  label: string;
  targets: Target[];
  error: string | null;
};
export function chatScope(
  room: Room,
  context: ChatContext,
  anchor?: CommentAnchor,
  pick?: Picked,
  explore = false,
): Scope {
  const { page, selection } = context;

  if (context.inspect) return inspectScope(room, context, context.inspect.session, pick);

  const selected = anchoredSelection(room, selection, anchor);

  if (explore) return layoutScope(selected, !!anchor?.nodeId && selected.length === 0);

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

function anchoredSelection(room: Room, selection: CanvasNode[], anchor?: CommentAnchor) {
  const pinned = anchor?.nodeId ? room.nodes.get(anchor.nodeId) : undefined;

  return pinned ? [pinned] : anchor && !anchor.unpinned ? [] : selection;
}

function inspectScope(
  room: Room,
  { selection, page }: ChatContext,
  session: CanvasNode,
  pick?: Picked,
): Scope {
  const frame = room.nodes.get(session.id);
  const valid =
    frame?.kind === "frame" &&
    frame.pageId === page.id &&
    selection.length === 1 &&
    selection[0].id === frame.id &&
    pick?.session === session &&
    pick.rev === frame.rev;

  return valid
    ? {
        label: frame.name + " · " + pick.label,
        targets: [{ id: frame.id, rev: frame.rev }],
        element: pick.target,
        error: null,
      }
    : {
        label: session.name,
        targets: [],
        error:
          frame?.rev !== session.rev
            ? "Frame updated. Pick an element again."
            : "Pick an element in the frame.",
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
type Failure = Attempt & {
  message: string;
  explore?: boolean;
  stateScope?: Scope;
  element?: ElementTarget;
};

type ChatResult = {
  created: string[];
  summary: string;
  imagesSkipped?: boolean;
  layout?: Layout;
  notice?: string;
  screenshot?: string;
  draft?: object;
};
type CheckResult = Attempt & { stateId?: string } & Pick<
    ChatResult,
    "screenshot" | "draft" | "layout"
  >;

export type Chat = {
  exploring: boolean;
  toggleExplore: () => void;
  review: Review | null;
  inspection: CheckResult | null;
  included: string[];
  include: (ids: string[]) => void;
  provider: Provider;
  pendingProvider: Provider;
  settings: AgentSettings;
  configure: (settings: AgentSettings) => void;
  pending: string | null;
  failure: Failure | null;
  choose: (next: Provider) => void;
  run: (thread: Attempt, scope: Scope, signal?: AbortSignal) => Promise<string | undefined>;
  stop: () => void;
};
function focusCreated(chat: ChatContext | undefined, pageId: string, created: string[]) {
  if (created.length && chat?.page.id === pageId && !chat.selection.length) chat.focus(created);
}

function referenceSelection(scope: Scope, included: string[]) {
  // Review opens a separate conversation. Manual inspector patches stay local.
  if (scope.state || scope.element?.patch) return undefined;

  return included;
}

export function useChat(
  context: ChatContext | undefined,
  draft: string,
  saved?: ChatSettings,
): Chat {
  const [references, setReferences] = useState<{ draft: string; ids: string[] }>({
    draft,
    ids: [],
  });
  const included = references.draft === draft ? references.ids : [];
  const [preferred, setPreferred] = useState<Provider>(() =>
    localStorage.getItem("sharpner:provider") === "claude" ? "claude" : "codex",
  );
  const [choice, setChoice] = useState<{ draft: string; settings: ChatSettings }>();
  const selected = choice?.draft === draft ? choice.settings : (saved ?? { provider: preferred });
  const { provider } = selected;
  const settings = selected[provider] ?? {};
  const [pendingProvider, setPendingProvider] = useState<Provider>(provider);
  const [exploreDraft, setExploreDraft] = useState<string | null>(null);
  const exploring = !context?.inspect && exploreDraft === draft;
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inspection, setInspection] = useState<CheckResult | null>(null);
  const request = useRef<AbortController | null>(null);
  const current = useRef(context);

  current.current = context;
  useEffect(() => () => request.current?.abort(), []);

  function recordResult({ id, revision }: Attempt, scope: Scope, result: ChatResult) {
    setInspection({
      id,
      revision: revision + 1,
      layout: result.layout,
      stateId: scope.state ? result.created[0] : undefined,
      screenshot: result.screenshot,
      draft: result.draft,
    });

    showNotices(provider, result);
  }

  const run = async ({ id, revision }: Attempt, scope: Scope, voice?: AbortSignal) => {
    if (!context || request.current || scope.error) return;

    const controller = new AbortController();
    const referenceIds = referenceSelection(scope, included);

    const signal = voice ? AbortSignal.any([controller.signal, voice]) : controller.signal;

    request.current = controller;

    if (!scope.state) setReferences({ draft: id, ids: included });

    setExploreDraft(scope.explore ? id : null);
    setChoice({ draft: id, settings: selected });
    setPendingProvider(provider);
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
        ...settings,
        referenceIds,
      };
      const result: ChatResult | null = scope.explore
        ? await exploreLayouts(json, signal, setReview)
        : await api<ChatResult>("/agent/chat", {
            method: "POST",
            signal,
            json: { ...json, element: scope.element, state: scope.state },
          });

      setExploreDraft(null);
      signal.throwIfAborted();

      if (!result) return;
      setChoice(undefined);

      recordResult({ id, revision }, scope, result);

      if (referenceIds) setReferences({ draft: id, ids: [] });

      focusCreated(current.current, page.id, result.created);

      return result.summary;
    } catch (e) {
      setFailure({
        id,
        revision,
        explore: scope.explore,
        stateScope: stateRetry(scope),
        element: scope.element,
        message: signal.aborted ? "Stopped." : (e as Error).message,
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
    pendingProvider,
    settings,
    configure: (next) => setChoice({ draft, settings: { ...selected, [provider]: next } }),
    included,
    include: (ids) => setReferences({ draft, ids }),
    pending,
    failure,
    inspection,
    choose: (next: Provider) => {
      setChoice({ draft, settings: { ...selected, provider: next } });
      setPreferred(next);
      localStorage.setItem("sharpner:provider", next);
    },
    run,
    stop: () => request.current?.abort(),
  };
}

function stateRetry(scope: Scope) {
  return scope.state ? scope : undefined;
}

function showNotices(provider: Provider, result: ChatResult) {
  if (result.notice) toast(result.notice);

  if (result.imagesSkipped)
    toast(`${providers[provider]} accepts text only. Screenshots were skipped.`);
}
