import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { ElementPatch } from "../shared/chat-schema";
import { scopeDesign } from "../shared/component-scope";
import { foundations } from "../shared/design-system";
import { cssValue, inspectElements, type Inspectable } from "../shared/inspect";
import { inspectDocument, inspectReply } from "../shared/inspect-document";
import { INTERACTION_READY_TIMEOUT_MS } from "../shared/interaction-document";
import { layoutHeight } from "../shared/layout";
import type { CanvasNode, DesignSystem } from "../shared/types";
import type { Inspection, Picked } from "./chat";
import type { Room } from "./room";
import "./inspect.css";

type Props = {
  inspect: Inspection;
  room: Room;
  onPick: (pick?: Picked) => void;
  disabled: boolean;
  onApply: () => void;
};
type Session = Props & { frame: CanvasNode; source: string; design: DesignSystem };
type Selection = { item: Inspectable; color: string; padding: number };

export default function Inspector(props: Props): ReactElement {
  const { room, inspect } = props;
  const frame = room.nodes.get(inspect.session.id);
  const cached = room.sources.get(inspect.session.id);

  if (!frame || !cached || cached.rev !== frame.rev) return <p role="status">Loading frame…</p>;

  return (
    <Projection
      key={frame.rev}
      {...props}
      frame={frame}
      source={cached.source}
      design={scopeDesign(cached.source, room.design())}
    />
  );
}

function unavailableReason(item?: Inspectable) {
  return item?.instance
    ? item.tag + " · Shared component. This instance has no editable text."
    : "Generated or ambiguous content. Pick an authored element.";
}

function useProjection({ inspect, source, design, frame, onPick }: Session) {
  const [session] = useState(() => {
    const token = crypto.randomUUID();
    const elements = inspectElements(source, design);
    const doc = inspectDocument(source, elements, design, location.origin, token);

    return { token, elements, doc, tokens: foundations(design.tokens) };
  });
  const iframe = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [unavailable, setUnavailable] = useState("");
  const [selection, setSelection] = useState<Selection>();
  const [patch, setPatch] = useState<ElementPatch>({});

  const close = useRef(inspect.close);

  close.current = inspect.close;

  useEffect(() => {
    const timer = setTimeout(
      () => setUnavailable("Couldn’t open this frame. Close Inspect and try again."),
      INTERACTION_READY_TIMEOUT_MS,
    );
    const receive = (event: MessageEvent) => {
      const reply = inspectReply(event, iframe.current?.contentWindow ?? null, session.token);

      if (!reply) return;

      if (reply.type === "inspect-exit") return close.current();

      if (reply.type === "inspect-ready") {
        clearTimeout(timer);
        setUnavailable("");
        setReady(true);

        return;
      }

      if (reply.type !== "inspect-pick") return;

      const item = session.elements.get(reply.offset);

      if (item && (item.style || item.text)) {
        setUnavailable("");
        setSelection({ item, color: reply.color, padding: reply.padding });
      } else {
        setUnavailable(unavailableReason(item));
        setSelection(undefined);
      }

      setPatch({});
    };

    addEventListener("message", receive);

    return () => {
      clearTimeout(timer);
      removeEventListener("message", receive);
    };
  }, [session]);

  useEffect(() => {
    if (ready) iframe.current?.focus({ preventScroll: true });
  }, [ready]);

  const dirty = Object.values(patch).some((value) => value !== undefined);

  useLayoutEffect(() => {
    if (!selection) return onPick(undefined);

    const { offset, tag, label } = selection.item;
    const { color, padding, text } = patch;

    onPick({
      session: inspect.session,
      rev: frame.rev,
      target: { offset, tag, patch: dirty ? patch : undefined },
      label,
    });
    iframe.current?.contentWindow?.postMessage(
      {
        type: "inspect-preview",
        token: session.token,
        offset,
        text,
        color: color && cssValue(color),
        padding: padding !== undefined ? cssValue(padding) : undefined,
      },
      "*",
    );
  }, [selection, patch, dirty, inspect.session, frame.rev, session, onPick]);

  return { iframe, session, ready, unavailable, selection, dirty, patch, setPatch };
}

type ViewportProps = {
  frame: CanvasNode;
  iframe: RefObject<HTMLIFrameElement | null>;
  doc: string;
  ready: boolean;
};

function Viewport({ frame, iframe, doc, ready }: ViewportProps) {
  const [fit, setFit] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    const el = viewport.current!;
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / frame.width)));

    observer.observe(el);

    return () => observer.disconnect();
  }, [frame.width]);

  const zoom = fit ? scale : 1;
  const height = layoutHeight(frame);

  return (
    <div className="inspect-stage">
      <div className="inspect-caption">
        <strong className="truncate">{frame.name}</strong>
        <span>Pick or use arrows and Enter</span>
        {scale < 1 && (
          <Button size="sm" variant="secondary" onClick={() => setFit(!fit)}>
            {fit ? "100%" : "Fit"}
          </Button>
        )}
      </div>
      <div className="inspect-viewport" ref={viewport}>
        <div style={{ width: frame.width * zoom, height: height * zoom }}>
          <iframe
            ref={iframe}
            title={"Inspect " + frame.name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'"
            srcDoc={doc}
            style={{
              width: frame.width,
              height,
              transform: "scale(" + zoom + ")",
              visibility: ready ? "visible" : "hidden",
            }}
          />
        </div>
      </div>
    </div>
  );
}

function Projection(props: Session) {
  const { inspect, source, frame, disabled, onApply } = props;
  const { iframe, session, ready, unavailable, selection, dirty, patch, setPatch } =
    useProjection(props);

  return (
    <>
      {createPortal(
        <Viewport frame={frame} iframe={iframe} doc={session.doc} ready={ready} />,
        inspect.stage,
      )}
      <div className="inspect-fields">
        {unavailable && <p role="alert">{unavailable}</p>}
        {!ready && !unavailable && <p role="status">Opening frame…</p>}
        {/<script\b/i.test(source) && <p>Scripts are paused. Generated content is unavailable.</p>}
        {selection && (
          <>
            <div className="inspect-actions">
              <strong>This instance only</strong>
              <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setPatch({})}>
                Reset
              </Button>
              <Button size="sm" disabled={disabled || !dirty} onClick={onApply}>
                Apply
              </Button>
            </div>
            {selection.item.text && (
              <label>
                Text
                <Input
                  maxLength={2000}
                  value={patch.text ?? selection.item.text.value}
                  onChange={(e) =>
                    setPatch({
                      ...patch,
                      text:
                        e.target.value === selection.item.text?.value ? undefined : e.target.value,
                    })
                  }
                />
              </label>
            )}
            {!selection.item.text && <p>Pick a text label to change its wording.</p>}
            {selection.item.style ? (
              <StyleFields
                selection={selection}
                patch={patch}
                setPatch={setPatch}
                tokens={session.tokens}
              />
            ) : (
              <p>Colour and padding come from the shared component.</p>
            )}
          </>
        )}
      </div>
    </>
  );
}

type StyleProps = {
  selection: Selection;
  patch: ElementPatch;
  setPatch: (patch: ElementPatch) => void;
  tokens: ReturnType<typeof foundations>;
};

function StyleFields({ selection, patch, setPatch, tokens }: StyleProps) {
  const color = patch.color ?? selection.color;
  const padding = patch.padding ?? selection.padding;

  return (
    <>
      <label>
        Colour
        <input
          type="color"
          value={color.startsWith("#") ? color : selection.color}
          onChange={(e) => setPatch({ ...patch, color: e.target.value })}
        />
        {tokens.colors.length > 0 && (
          <NativeSelect
            aria-label="Colour token"
            value={color.startsWith("--") ? color : ""}
            onChange={(e) => setPatch({ ...patch, color: e.target.value || undefined })}
          >
            <NativeSelectOption value="">Custom colour</NativeSelectOption>
            {tokens.colors.map(({ name }) => (
              <NativeSelectOption key={name} value={name}>
                {name.slice(8)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </label>
      <label>
        Padding
        <Input
          type="number"
          min={0}
          max={128}
          value={typeof padding === "number" ? padding : ""}
          onChange={(e) =>
            setPatch({
              ...patch,
              padding: e.target.value
                ? Math.min(128, Math.max(0, Math.round(e.target.valueAsNumber)))
                : undefined,
            })
          }
        />
        {tokens.spacing.length > 0 ? (
          <NativeSelect
            aria-label="Padding token"
            value={typeof padding === "string" ? padding : ""}
            onChange={(e) => setPatch({ ...patch, padding: e.target.value || undefined })}
          >
            <NativeSelectOption value="">Pixels</NativeSelectOption>
            {tokens.spacing.map(({ name }) => (
              <NativeSelectOption key={name} value={name}>
                {name.slice(2)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <span>px</span>
        )}
      </label>
    </>
  );
}
