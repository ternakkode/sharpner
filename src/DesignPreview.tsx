import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { DesignSource } from "../shared/agent";
import { specimenWidth } from "../shared/catalog-specimens";
import { scopeDesign } from "../shared/component-scope";
import { frameDocument, renderedHtml, type DesignSystem } from "../shared/types";
import type { SavedNode } from "../shared/versions";

type PreviewProps = {
  label: string;
  node: SavedNode | DesignSource;
  design: DesignSystem;
  actualSize?: boolean;
  viewportWidth?: number;
};

export function DesignPreview({
  label,
  node,
  design,
  actualSize,
  viewportWidth,
}: PreviewProps): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [available, setAvailable] = useState(0);
  const [height, setHeight] = useState(node.height ?? 800);
  const width = viewportWidth ?? specimenWidth(node);
  const scale = actualSize ? 1 : Math.min(1, available / width);
  const doc = useMemo(() => {
    const html = renderedHtml(node, node.source, design);

    return frameDocument(html, {
      base: location.origin,
      design: scopeDesign(html, design),
      measure: node.height === null,
    });
  }, [node, design]);

  useEffect(() => {
    const observer = new ResizeObserver((entries) => setAvailable(entries[0]!.contentRect.width));

    observer.observe(box.current!);
    const measure = (e: MessageEvent) => {
      if (node.height !== null || e.source !== frame.current?.contentWindow) return;

      const h = e.data?.sharpnerHeight;

      if (Number.isFinite(h) && h > 0) setHeight(Math.min(h, 32000));
    };

    window.addEventListener("message", measure);

    return () => {
      observer.disconnect();
      window.removeEventListener("message", measure);
    };
  }, [node]);

  return (
    <figure className="grid min-w-0 content-start gap-2">
      <figcaption className="flex justify-between">
        {label}
        <span className="text-muted-foreground">
          Revision {node.rev} · {width} × {node.height ?? "auto"}
        </span>
      </figcaption>
      <div ref={box} className="max-h-[51dvh] overflow-auto rounded-lg bg-canvas">
        <div
          className="mx-auto overflow-hidden"
          style={{ width: width * scale, height: height * scale }}
        >
          <iframe
            ref={frame}
            title={`${label} · ${node.name}`}
            sandbox="allow-scripts"
            tabIndex={-1}
            srcDoc={doc}
            className="pointer-events-none origin-top-left border-0 bg-white"
            style={{ width, height, transform: `scale(${scale})` }}
          />
        </div>
      </div>
    </figure>
  );
}
