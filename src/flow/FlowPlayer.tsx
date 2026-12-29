import { useEffect, useRef, useState, type ReactElement } from "react";
import { IconArrowLeft, IconPlayerStop, IconRotateClockwise } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { scopeDesign } from "../../shared/component-scope";
import type { Flow } from "../../shared/flow";
import { INTERACTION_READY_TIMEOUT_MS } from "../../shared/interaction-document";
import type { CanvasNode } from "../../shared/types";
import { InteractionFrame } from "../InteractionFrame";
import type { Room } from "../room";

type PlayerProps = { room: Room; flow: Flow; stop: (reason?: "timeout") => void };

export function FlowPlayer({ room, flow, stop }: PlayerProps): ReactElement {
  const [reset, setReset] = useState(0);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) stop();
    };

    document.addEventListener("visibilitychange", hide);

    return () => document.removeEventListener("visibilitychange", hide);
  }, [stop]);

  return (
    <Session key={reset} room={room} flow={flow} stop={stop} reset={() => setReset((r) => r + 1)} />
  );
}

type SessionProps = PlayerProps & { reset: () => void };

function Session({ room, flow, stop, reset }: SessionProps) {
  const [history, setHistory] = useState([flow.start.id]);
  const [inputs] = useState(() => new Map<string, string>());
  const id = history.at(-1)!;
  const frame = room.nodes.get(id)!;

  const actions = flow.transitions.filter((t) => t.from.id === id);

  return (
    <div className="grid min-w-0 gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-1">
        <strong className="mr-auto min-w-0 truncate" aria-live="polite">
          {flow.name} · {frame.name}
        </strong>
        <Button
          variant="ghost"
          disabled={history.length === 1}
          onClick={() => setHistory(history.slice(0, -1))}
        >
          <IconArrowLeft aria-hidden />
          Back
        </Button>
        <Button variant="ghost" onClick={reset}>
          <IconRotateClockwise aria-hidden />
          Reset
        </Button>
        <Button variant="secondary" onClick={() => stop()}>
          <IconPlayerStop aria-hidden />
          Stop
        </Button>
      </div>
      <Stage key={id} frame={frame} room={room} stop={stop} inputs={inputs} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!actions.length && <span className="text-muted-foreground">End of flow</span>}
        {actions.map(({ label, to }) => (
          <Button
            size="lg"
            className="h-auto min-h-8 max-w-full whitespace-normal break-all"
            key={label}
            title={room.nodes.get(to.id)?.name}
            onClick={() => setHistory([...history, to.id])}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

type StageProps = Pick<PlayerProps, "room" | "stop"> & {
  frame: CanvasNode;
  inputs: Map<string, string>;
};

function Stage({ frame, room, inputs, stop }: StageProps) {
  const box = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const { id, width } = frame;
  const height = room.heightOf(frame);
  const scale = Math.min(1, available / width);
  const source = room.sources.get(id);
  const html = source?.rev === frame.rev && room.designReady() ? source.source : undefined;
  const waiting = html === undefined;

  useEffect(() => {
    room.needFlowSource(id);
    const observer = new ResizeObserver((entries) => setAvailable(entries[0]!.contentRect.width));

    observer.observe(box.current!);

    return () => {
      observer.disconnect();
      room.needFlowSource(null);
    };
  }, [room, id]);
  const onStop = useRef(stop);

  onStop.current = stop;
  useEffect(() => {
    if (!waiting) return;

    const timer = setTimeout(() => onStop.current("timeout"), INTERACTION_READY_TIMEOUT_MS);

    return () => clearTimeout(timer);
  }, [waiting]);

  return (
    <div ref={box} className="max-h-[55dvh] min-w-0 overflow-auto rounded-lg bg-canvas">
      {html === undefined ? (
        <p role="status" className="p-6 text-center">
          Loading frame…
        </p>
      ) : (
        <div
          className="mx-auto overflow-hidden"
          style={{ width: width * scale, height: height * scale }}
        >
          <div
            className="relative origin-top-left [--inv:1] [&_iframe]:block [&_iframe]:bg-white"
            style={{ width, height, transform: `scale(${scale})` }}
          >
            <InteractionFrame
              id={id}
              title={`Interact with ${frame.name}`}
              html={html}
              design={scopeDesign(html, room.design())}
              width={width}
              height={height}
              onStop={stop}
              inputs={inputs}
            />
          </div>
        </div>
      )}
    </div>
  );
}
