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
import { childrenOf } from "../shared/layout";
import type { CanvasNode, CommentAnchor, Page } from "../shared/types";
import { api } from "./api";
import type { Room } from "./room";

export type ChatContext = {
  fileId: string;
  page: Page;
  selection: CanvasNode[];
  focus: (ids: string[]) => void;
};

type Scope = { label: string; targets: Target[]; error: string | null };
export function chatScope(room: Room, context: ChatContext, anchor?: CommentAnchor): Scope {
  const { page, selection } = context;
  const pinned = anchor?.nodeId ? room.nodes.get(anchor.nodeId) : undefined;
  const selected = pinned ? [pinned] : anchor && !anchor.unpinned ? [] : selection;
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
type Failure = Attempt & { message: string };

type ChatResult = {
  created: string[];
  summary: string;
  imagesSkipped?: boolean;
  notice?: string;
  screenshot?: string;
  draft?: object;
};
type Inspection = Attempt & Pick<ChatResult, "screenshot" | "draft">;

type Chat = {
  inspection: Inspection | null;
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
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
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
    setChoice({ draft: id, settings: selected });
    setPendingProvider(provider);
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
          ...settings,
          referenceIds: included,
        },
      });

      signal.throwIfAborted();
      setChoice(undefined);
      setInspection({
        id,
        revision: revision + 1,
        screenshot: result.screenshot,
        draft: result.draft,
      });
      setReferences({ draft: id, ids: [] });

      showNotices(provider, result);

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
        message: signal.aborted ? "Stopped." : (e as Error).message,
      });
    } finally {
      request.current = null;
      setPending(null);
    }
  };

  return {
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

function showNotices(provider: Provider, result: ChatResult) {
  if (result.notice) toast(result.notice);

  if (result.imagesSkipped)
    toast(`${providers[provider]} accepts text only. Screenshots were skipped.`);
}
