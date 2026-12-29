import { useEffect, useRef, useState } from "react";
import { hasSource, maxTargets, type Provider, type Target } from "../shared/agent";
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

type Chat = {
  provider: Provider;
  pending: string | null;
  failure: Failure | null;
  choose: (next: Provider) => void;
  run: (thread: Attempt, scope: Scope) => Promise<void>;
  stop: () => void;
};
export function useChat(context?: ChatContext): Chat {
  const [provider, setProvider] = useState<Provider>(() =>
    localStorage.getItem("sharpner:provider") === "claude" ? "claude" : "codex",
  );
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const request = useRef<AbortController | null>(null);
  const current = useRef(context);

  current.current = context;
  useEffect(() => () => request.current?.abort(), []);

  const run = async ({ id, revision }: Attempt, scope: Scope) => {
    if (!context || request.current || scope.error) return;

    const controller = new AbortController();

    request.current = controller;
    setPending(id);
    setFailure(null);
    const { fileId, page } = context;

    try {
      const result = await api<{ created: string[] }>("/agent/chat", {
        method: "POST",
        signal: controller.signal,
        json: {
          fileId,
          pageId: page.id,
          threadId: id,
          revision,
          targets: scope.targets,
          provider,
          element: scope.element,
        },
      });

      if (
        result.created.length &&
        current.current?.page.id === page.id &&
        !current.current.selection.length
      ) {
        current.current.focus(result.created);
      }
    } catch (e) {
      setFailure({
        id,
        revision,
        element: scope.element,
        message: controller.signal.aborted ? "Stopped." : (e as Error).message,
      });
    } finally {
      request.current = null;
      setPending(null);
    }
  };

  return {
    provider,
    pending,
    failure,
    choose: (next: Provider) => {
      setProvider(next);
      localStorage.setItem("sharpner:provider", next);
    },
    run,
    stop: () => request.current?.abort(),
  };
}
