import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { IconArrowRight, IconPlayerPlay, IconPlus, IconX } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  actionLimit,
  flowNameLimit,
  staleFrames,
  transitionLimit,
  transitionProblem,
  type Flow,
  type FlowFrame,
  type Transition,
} from "../../shared/flow";
import type { CanvasNode } from "../../shared/types";
import { api } from "../api";
import { ResponsiveDialog } from "../dialog-runtime";
import type { Room } from "../room";
import { FlowPlayer } from "./FlowPlayer";

type Props = {
  fileId: string;
  room: Room;
  selected?: string;
  open: boolean;
  onClose: () => void;
};

export function FlowDialog({ fileId, room, selected, open, onClose }: Props): ReactElement {
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Prototype flow"
      className="sm:max-w-[min(94vw,56rem)]"
    >
      {open && (
        <Prototype key={fileId} path={`/files/${fileId}/flow`} room={room} selected={selected} />
      )}
    </ResponsiveDialog>
  );
}

type PrototypeProps = { path: string; room: Room; selected?: string };

function Prototype({ path, room, selected }: PrototypeProps) {
  const [saved, setSaved] = useState<Flow | null>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    api<Flow | null>(path, { signal: controller.signal })
      .then(setSaved)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [path]);

  if (error) return <p role="alert">{error} Reopen Prototype flow to try again.</p>;

  if (saved === undefined) return <p role="status">Loading flow…</p>;

  return <Editor room={room} path={path} selected={selected} saved={saved} onSave={setSaved} />;
}

const connected = "open";

type EditorProps = PrototypeProps & { saved: Flow | null; onSave: (flow: Flow) => void };

function reference(node: CanvasNode): FlowFrame {
  return { id: node.id, rev: node.rev };
}

function newFlow(frames: CanvasNode[], selected?: string): Flow {
  const start = reference(frames.find((n) => n.id === selected) ?? frames[0]!);

  return { revision: 0, name: "", start, transitions: [] };
}

function Editor({ room, path, selected, saved, onSave }: EditorProps) {
  const frames = useMemo(
    () => [...room.nodes.values()].filter((n) => n.kind === "frame"),
    [room, room.dataRevision],
  );
  const [draft, setDraft] = useState<Flow | null>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const play = useRef<HTMLButtonElement>(null);
  const online = room.status === connected;
  const stale = draft ? staleFrames(draft, room.nodes) : [];
  const valid = online && stale.length === 0;

  useEffect(() => {
    if (!valid) setPlaying(false);
  }, [valid]);

  function stop(reason?: "timeout") {
    setPlaying(false);

    if (reason) setError("This frame didn’t finish loading. Play the flow again.");

    requestAnimationFrame(() => play.current?.focus());
  }

  async function save(flow: Flow) {
    setBusy(true);
    setError("");

    try {
      const result = await api<Flow>(path, { method: "PUT", json: flow });

      onSave(result);
      setDraft(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (playing && valid && saved) return <FlowPlayer room={room} flow={saved} stop={stop} />;

  if (frames.length < 2)
    return (
      <p role="status">
        {online
          ? "This flow needs at least two frames. Ask Chat to add frames to this file."
          : "Reconnect to build or play a flow."}
      </p>
    );

  const flow = draft ?? newFlow(frames, selected);
  const problem = transitionProblem(flow);
  const change = (next: Flow) => {
    setError("");
    setDraft(next);
  };

  const editable = online && !busy;

  return (
    <div className="grid min-w-0 gap-4 text-xs">
      <fieldset disabled={!editable} className="grid min-w-0 gap-4">
        <Definition flow={flow} change={change} frames={frames} room={room} />
        <Issues flow={flow} room={room} change={change} stale={stale} problem={problem} />
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <Actions
        flow={flow}
        dirty={saved !== draft}
        valid={valid && !problem}
        busy={busy}
        save={save}
        play={play}
        start={() => {
          setError("");
          setPlaying(true);
        }}
      />
    </div>
  );
}

type ActionProps = {
  flow: Flow;
  dirty: boolean;
  valid: boolean;
  busy: boolean;
  save: (flow: Flow) => Promise<void>;
  play: React.RefObject<HTMLButtonElement | null>;
  start: () => void;
};

function Actions({ flow, dirty, valid, busy, save, play, start }: ActionProps) {
  const complete =
    flow.name.trim() && flow.transitions.length && flow.transitions.every((t) => t.label.trim());
  const canSave = dirty && complete && valid && !busy;
  const canPlay = flow.revision > 0 && !dirty && valid;

  return (
    <div className="flex items-center justify-end gap-2">
      <span className="mr-auto text-muted-foreground" role="status">
        {busy ? "Saving…" : dirty ? "Unsaved changes" : canPlay ? "Saved in this file" : ""}
      </span>
      <Button
        size="lg"
        variant={canPlay ? "secondary" : "default"}
        disabled={!canSave}
        onClick={() => void save(flow)}
      >
        Save flow
      </Button>
      <Button size="lg" ref={play} disabled={!canPlay} onClick={start}>
        <IconPlayerPlay aria-hidden />
        Play
      </Button>
    </div>
  );
}

type Edit = { flow: Flow; room: Room; change: (next: Flow) => void };

type IssuesProps = Edit & { stale: FlowFrame[]; problem: string | null };

function Issues({ flow, room, change, stale, problem }: IssuesProps) {
  if (room.status !== connected) return <p role="alert">Reconnect to save or play this flow.</p>;

  if (!stale.length) return problem && <p role="alert">{problem}</p>;

  if (stale.some(({ id }) => room.nodes.get(id)?.kind !== "frame"))
    return <p role="alert">A frame is missing. Replace it or remove its transitions.</p>;

  const refresh = ({ id }: FlowFrame) => reference(room.nodes.get(id)!);
  const names = new Set(stale.map(({ id }) => room.nodes.get(id)!.name));

  return (
    <div className="flex flex-wrap items-center gap-2" role="alert">
      <span className="break-words">
        Changed since this flow was built · {[...names].join(", ")}
      </span>
      <Button
        variant="secondary"
        onClick={() =>
          change({
            ...flow,
            start: refresh(flow.start),
            transitions: flow.transitions.map((t) => ({
              ...t,
              from: refresh(t.from),
              to: refresh(t.to),
            })),
          })
        }
      >
        Use latest revisions
      </Button>
    </div>
  );
}

type DefinitionProps = Edit & { frames: CanvasNode[] };

function addTransition(flow: Flow, frames: CanvasNode[]): Flow {
  const from = flow.transitions.at(-1)?.to ?? flow.start;
  const visited = new Set([flow.start.id, ...flow.transitions.map((t) => t.to.id)]);
  const to = reference(
    frames.find((n) => !visited.has(n.id)) ?? frames.find((n) => n.id !== from.id)!,
  );

  return { ...flow, transitions: [...flow.transitions, { from, to, label: "" }] };
}

function Definition({ flow, room, change, frames }: DefinitionProps) {
  const { transitions } = flow;
  const options = useMemo(() => {
    const pages = new Map(room.pages.map((page) => [page.id, page.name]));

    return frames.map((node) => (
      <NativeSelectOption key={node.id} value={node.id}>
        {node.name} · {pages.get(node.pageId)}
      </NativeSelectOption>
    ));
  }, [frames, room.pages]);

  function picker(label: string, frame: FlowFrame, pick: (next: FlowFrame) => void) {
    return (
      <NativeSelect
        className="w-full min-w-0"
        aria-label={label}
        value={frame.id}
        onChange={(event) => pick(reference(room.nodes.get(event.target.value)!))}
      >
        {room.nodes.get(frame.id)?.kind !== "frame" && (
          <NativeSelectOption value={frame.id} disabled>
            Missing frame
          </NativeSelectOption>
        )}
        {options}
      </NativeSelect>
    );
  }

  function update(index: number, patch: Partial<Transition>) {
    change({
      ...flow,
      transitions: transitions.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    });
  }

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">
          Flow name
          <Input
            data-autofocus
            value={flow.name}
            maxLength={flowNameLimit}
            placeholder="Issue triage"
            onChange={(event) => change({ ...flow, name: event.target.value })}
          />
        </label>
        <label className="grid min-w-0 gap-1.5">
          Start frame{picker("Start frame", flow.start, (start) => change({ ...flow, start }))}
        </label>
      </div>
      <div className="grid min-w-0 gap-2">
        <p className="text-muted-foreground">
          Each transition adds an action button to the player.
        </p>
        {transitions.map(({ from, to, label }, i) => (
          <div
            key={i}
            className="grid min-w-0 grid-cols-[1fr_auto_1fr_auto] items-center gap-2 border-t pt-2 sm:grid-cols-[1fr_auto_1fr_1fr_auto]"
          >
            {picker(`From ${i + 1}`, from, (next) => update(i, { from: next }))}
            <IconArrowRight aria-hidden className="size-4 text-muted-foreground" />
            {picker(`To ${i + 1}`, to, (next) => update(i, { to: next }))}
            <Input
              className="max-sm:col-span-3 max-sm:row-start-2"
              aria-label={`Action ${i + 1}`}
              placeholder="Action name"
              value={label}
              maxLength={actionLimit}
              onChange={(event) => update(i, { label: event.target.value })}
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={`Remove transition ${i + 1}`}
              onClick={() =>
                change({ ...flow, transitions: transitions.filter((_, j) => j !== i) })
              }
            >
              <IconX aria-hidden />
            </Button>
          </div>
        ))}
        <Button
          variant="secondary"
          className="justify-self-start"
          onClick={() => change(addTransition(flow, frames))}
          disabled={transitions.length >= transitionLimit}
        >
          <IconPlus aria-hidden />
          Add transition
        </Button>
      </div>
    </>
  );
}
