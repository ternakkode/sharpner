import { useState, type ReactElement } from "react";
import { IconArrowUpRight, IconPlus } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { providers } from "../shared/agent";
import { frameStates, type FrameState, type StateLink } from "../shared/frame-review";
import type { CanvasNode, CommentThread } from "../shared/types";
import type { Chat } from "./chat";
import type { Room } from "./room";

type Props = {
  online: boolean;
  agent: Chat;
  frame: CanvasNode;
  links: StateLink[];
  room: Room;
  close: () => void;
  onThread: (thread: CommentThread) => void;
  locate: (id: string) => void;
};

export function FrameStates({
  frame,
  online,
  agent,
  links,
  room,
  close,
  onThread,
  locate,
}: Props): ReactElement {
  const [creating, setCreating] = useState<FrameState>();
  const [error, setError] = useState("");
  const { id, pageId, name, rev } = frame;
  const original = links.find((link) => link.frameId === id && room.nodes.has(link.originalId));

  const related = links.filter((link) => link.originalId === id && room.nodes.has(link.frameId));

  const earlier = related.filter((link) => link.originalRev !== rev);

  async function create(state: FrameState) {
    setCreating(state);
    setError("");

    try {
      const body = `Create the ${state.toLowerCase()} state of “${name}” (revision ${rev}) in a new frame. Keep the original unchanged.`;
      const thread = await room.createComment(
        { pageId, nodeId: null, x: 0, y: 0, unpinned: true },
        body,
      );

      close();
      onThread(thread);
      void agent.run(thread, { state, targets: [{ id, rev }], label: name, error: null });
    } catch (e) {
      setError((e as Error).message);
      setCreating(undefined);
    }
  }

  if (original) {
    return (
      <div>
        {original.state} · Based on revision {original.originalRev}
        <Button size="sm" variant="link" onClick={() => locate(original.originalId)}>
          Show original
        </Button>
      </div>
    );
  }

  return (
    <section className="grid gap-2 border-t pt-3" aria-label="Frame states">
      <strong>Frame states</strong>
      <p className="text-muted-foreground">
        Ask {providers[agent.provider]} in Chat to create a separate frame using this revision and
        the file’s design system.
      </p>
      <div className="flex flex-wrap gap-2">
        {frameStates.map((state) => {
          const linked = related.find((link) => link.state === state && link.originalRev === rev);

          return linked ? (
            <Button
              key={state}
              variant="secondary"
              size="lg"
              onClick={() => locate(linked.frameId)}
            >
              {state}
              <IconArrowUpRight aria-hidden />
            </Button>
          ) : (
            <Button
              key={state}
              size="lg"
              variant="outline"
              disabled={!online || !!agent.pending || !!creating}
              aria-label={`Create ${state.toLowerCase()} state in Chat`}
              onClick={() => void create(state)}
            >
              <IconPlus aria-hidden />
              {creating === state ? "Starting Chat…" : state}
            </Button>
          );
        })}
      </div>
      {earlier.length > 0 && (
        <details>
          <summary>States from earlier revisions</summary>
          {earlier.map((link) => (
            <Button
              key={link.frameId}
              size="sm"
              variant="link"
              onClick={() => locate(link.frameId)}
            >
              {link.state} · Revision {link.originalRev}
            </Button>
          ))}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
