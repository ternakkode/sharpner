import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PREVIEW_PACE_MESSAGE, type PreviewPaceMessage } from "../shared/preview-pacing";
import { frameDocument, type DesignSystem } from "../shared/types";

type Layer = { doc: string; key: number; ready: boolean };

function sameDesign(a: DesignSystem, b: DesignSystem) {
  return a === b || (a.tokens === b.tokens && a.components.length === b.components.length &&
    a.components.every((component, i) => {
      const other = b.components[i]!;
      return component === other || (component.tag === other.tag && component.html === other.html);
    }));
}

function liveDocument(html: string, design: DesignSystem) {
  return frameDocument(html, { measure: true, pace: true, base: location.origin, design });
}

type PreviewProps = { id: string; width: number; height: number; paused: boolean; share: number };

/**
 * The shown iframe stays until its replacement has loaded and styled. Only the newest document
 * carries the node id, which is how the canvas routes its auto-height messages. Pass `design`
 * through `scopeDesign` so edits to unused components leave the live iframe intact.
 */
export const LiveFrame = memo(function LiveFrame({ html, design, ...preview }: PreviewProps & { html: string; design: DesignSystem }) {
  const [previewState, setPreviewState] = useState<{ html: string; design: DesignSystem; layers: Layer[] }>(() => ({
    html, design, layers: [{ doc: liveDocument(html, design), key: 0, ready: false }],
  }));
  const { layers } = previewState;
  const newest = layers[layers.length - 1]!;
  if (previewState.html !== html || previewState.design !== design) {
    const doc = previewState.html === html && sameDesign(previewState.design, design)
      ? newest.doc
      : liveDocument(html, design);
    const shown = layers.find((layer) => layer.ready);
    setPreviewState({
      html,
      design,
      layers: newest.doc === doc ? layers : [...(shown ? [shown] : []), { doc, key: newest.key + 1, ready: false }],
    });
  }
  const reveal = useCallback((key: number) => setPreviewState((current) => {
    const layer = current.layers[current.layers.length - 1]!;
    return layer.key !== key || layer.ready ? current
      : { ...current, layers: [{ ...layer, ready: true }] };
  }), []);
  return layers.map((layer) => (
    <LiveDocument key={layer.key} layer={layer} latest={layer === newest} reveal={reveal} {...preview} />
  ));
});

const LiveDocument = memo(function LiveDocument({ id, width, height, paused, share, layer, latest, reveal }: PreviewProps & {
  layer: Layer; latest: boolean; reveal: (key: number) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const revealFrame = useRef(0);
  const pace = useCallback(() => {
    const message: PreviewPaceMessage = { type: PREVIEW_PACE_MESSAGE, paused, share };
    frame.current?.contentWindow?.postMessage(message, "*");
  }, [paused, share]);
  useEffect(pace, [pace]);
  useLayoutEffect(() => () => cancelAnimationFrame(revealFrame.current), []);
  return (
    <iframe
      ref={frame}
      data-id={latest ? id : undefined}
      title={id}
      aria-hidden={latest ? undefined : true}
      tabIndex={latest ? undefined : -1}
      sandbox="allow-scripts"
      srcDoc={layer.doc}
      style={{ width, height, opacity: layer.ready ? 1 : 0, zIndex: latest ? 1 : 0, transition: "none" }}
      onLoad={() => {
        pace();
        if (layer.ready) return;
        cancelAnimationFrame(revealFrame.current);
        // Keep the backdrop through the first styled paint, then swap on the next frame.
        revealFrame.current = requestAnimationFrame(() => {
          revealFrame.current = requestAnimationFrame(() => reveal(layer.key));
        });
      }}
    />
  );
});
