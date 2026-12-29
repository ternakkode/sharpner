import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { scopeDesign } from "../shared/component-scope";
import type { DesignSystem } from "../shared/types";
import type { Room } from "./room";

type FrameDocument = { source: string; design: DesignSystem };

/** A mounted tool needs its own current document even when the frame is offscreen. */
export function useFrameDocument(
  room: Room,
  owner: "flow" | "inspect",
  id: string,
): FrameDocument | undefined {
  const cached = useSyncExternalStore(room.subscribeDocuments, () => room.sources.get(id));
  const system = useSyncExternalStore(room.subscribeDocuments, () => room.design());
  const source = cached && cached.rev === room.nodes.get(id)?.rev ? cached.source : undefined;
  const document = useMemo(() => {
    if (source === undefined) return;

    const design = scopeDesign(source, system);

    return { source, design, ...room.requirements(design) };
  }, [room, source, system]);

  useLayoutEffect(() => {
    room.needDocument(owner, [id, ...(document?.ids ?? [])]);

    return () => room.needDocument(owner, []);
  }, [room, owner, id, document]);

  return document?.ready ? document : undefined;
}
