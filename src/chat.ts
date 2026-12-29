import { useEffect, useRef, useState } from "react";
import { toast } from "./toast";
import { providers, hasSource, maxTargets, type Provider, type Target } from "../shared/agent";
import type { ElementTarget } from "../shared/chat-schema";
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

type Scope = { element?: ElementTarget; label: string; targets: Target[]; error: string | null };
export function chatScope(
  room: Room,
  context: ChatContext,
  anchor?: CommentAnchor,
  pick?: Picked,
): Scope {
  const { page, selection } = context;

  if (context.inspect) return inspectScope(room, context, context.inspect.session, pick);

  const selected = anchoredSelection(room, selection, anchor);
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
type Failure = Attempt & { message: string; element?: ElementTarget };

type ChatResult = {
  created: string[];
  summary: string;
  imagesSkipped?: boolean;
  screenshot?: string;
  draft?: object;
};
type CheckResult = Attempt & Pick<ChatResult, "screenshot" | "draft">;

type Chat = {
  inspection: CheckResult | null;
  included: string[];
  include: (ids: string[]) => void;
  provider: Provider;
  pending: string | null;
  failure: Failure | null;
  choose: (next: Provider) => void;
  run: (thread: Attempt, scope: Scope, signal?: AbortSignal) => Promise<string | undefined>;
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
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inspection, setInspection] = useState<CheckResult | null>(null);
  const request = useRef<AbortController | null>(null);
  const current = useRef(context);

  current.current = context;
  useEffect(() => () => request.current?.abort(), []);

  const run = async ({ id, revision }: Attempt, scope: Scope, voice?: AbortSignal) => {
    if (!context || request.current || scope.error) return;

    const controller = new AbortController();

    const signal = voice ? AbortSignal.any([controller.signal, voice]) : controller.signal;

    request.current = controller;
    setReferences({ draft: id, ids: included });
    setPending(id);
    setFailure(null);
    const { fileId, page } = context;

    try {
      const result = await api<ChatResult>("/agent/chat", {
        method: "POST",
        signal,
        json: {
          fileId,
          pageId: page.id,
          threadId: id,
          revision,
          targets: scope.targets,
          provider,
          referenceIds: scope.element?.patch ? undefined : included,
          element: scope.element,
        },
      });

      signal.throwIfAborted();
      setInspection({
        id,
        revision: revision + 1,
        screenshot: result.screenshot,
        draft: result.draft,
      });
      if (!scope.element?.patch) setReferences({ draft: id, ids: [] });

      if (result.imagesSkipped)
        toast(`${providers[provider]} accepts text only. Screenshots were skipped.`);

      if (
        result.created.length &&
        current.current?.page.id === page.id &&
        !current.current.selection.length
      ) {
        current.current.focus(result.created);
      }

      return result.summary;
    } catch (e) {
      setFailure({
        id,
        revision,
        element: scope.element,
        message: signal.aborted ? "Stopped." : (e as Error).message,
      });
    } finally {
      request.current = null;
      setPending(null);
    }
  };

  return {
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
