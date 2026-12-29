import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { IconRestore } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { specimenWidth } from "../shared/catalog-specimens";
import { scopeDesign } from "../shared/component-scope";
import { frameDocument, renderedHtml, type DesignSystem } from "../shared/types";
import { versionLimit, type Comparison, type SavedNode, type Version } from "../shared/versions";
import { api } from "./api";
import { askConfirm } from "./dialog";
import { ResponsiveDialog } from "./dialog-runtime";

type Props = { fileId: string; open: boolean; onClose: () => void };

export function VersionHistory({ fileId, open, onClose }: Props): ReactElement {
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Version history"
      description={`Compare the last ${versionLimit} design changes from local Chat in this file. Restoring a turn keeps the conversation.`}
      className="sm:max-w-[min(94vw,72rem)]"
    >
      {open && <Versions key={fileId} path={`/files/${fileId}/versions`} />}
    </ResponsiveDialog>
  );
}

function useVersionData<T>(path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    api<T>(path, { signal: controller.signal })
      .then(setData)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [path]);

  return { data, setData, error };
}

type VersionListProps = { path: string };

function Versions({ path }: VersionListProps) {
  const { data: versions, setData: setVersions, error } = useVersionData<Version[]>(path);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);

  if (error) return <p role="alert">{error}</p>;

  if (!versions) return <p role="status">Loading versions…</p>;

  const version = versions.find((v) => v.id === selected) ?? versions[0];

  if (!version) return <p>No saved changes yet. Ask Chat to create or edit a design.</p>;

  return (
    <div className="grid min-w-0 gap-3 text-xs">
      <NativeSelect
        className="w-full min-w-0"
        aria-label="Chat turn"
        value={version.id}
        disabled={busy}
        onChange={(event) => setSelected(event.target.value)}
      >
        {versions.map((v, i) => (
          <NativeSelectOption value={v.id} key={v.id}>
            {i === 0 ? "Latest · " : ""}
            {new Date(v.createdAt).toLocaleString()} · {v.agent} · {v.page} · {v.names.join(", ")}
            {v.restoredAt ? " (restored)" : ""}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Turn
        key={version.id}
        path={`${path}/${version.id}`}
        version={version}
        busy={busy}
        setBusy={setBusy}
        onRestored={() =>
          setVersions(versions.map((v) => (v === version ? { ...v, restoredAt: Date.now() } : v)))
        }
      />
    </div>
  );
}

type TurnProps = {
  path: string;
  version: Version;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onRestored: () => void;
};

function restoreImpact(edited: number, added: number) {
  return [
    edited ? `Restore ${edited} ${edited === 1 ? "design" : "designs"}` : "",
    added ? `Remove ${added} new ${added === 1 ? "frame" : "frames"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function Turn({ path, version, busy, setBusy, onRestored }: TurnProps) {
  const { data: saved, error: loadError } = useVersionData<Comparison>(path);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  if (loadError) return <p role="alert">{loadError}</p>;

  if (!saved) return <p role="status">Loading comparison…</p>;

  const { before, after } = saved;
  const node = after.nodes.find((n) => n.id === selected) ?? after.nodes[0]!;
  const old = before.nodes.find((n) => n.id === node.id);
  const added = after.nodes.length - before.nodes.length;
  const impact = restoreImpact(before.nodes.length, added);

  async function restore() {
    if (
      !(await askConfirm({
        title: "Restore the whole turn?",
        message: `${impact}. This keeps both previews. You can’t redo the turn.`,
        confirm: "Restore",
        danger: !!added,
      }))
    )
      return;

    setBusy(true);
    setError("");

    try {
      await api(`${path}/restore`, { method: "POST" });
      onRestored();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {after.nodes.length > 1 ? (
        <NativeSelect
          className="w-full min-w-0"
          aria-label="Compare design"
          value={node.id}
          onChange={(event) => setSelected(event.target.value)}
        >
          {after.nodes.map((n, i) => (
            <NativeSelectOption key={n.id} value={n.id}>
              {i + 1}. {n.name} · {n.kind}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : (
        <strong className="min-w-0 break-words">{node.name}</strong>
      )}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2" key={node.id}>
        {old ? (
          <Preview label="Before" node={old} design={before.design} />
        ) : (
          <div className="grid gap-2 sm:grid-rows-[auto_1fr]">
            <span>Before</span>
            <p className="grid place-items-center rounded-lg border border-dashed p-3 text-muted-foreground">
              This frame was new.
            </p>
          </div>
        )}
        <Preview label="After" node={node} design={after.design} />
      </div>
      {error && <p role="alert">{error}</p>}
      {version.restoredAt ? (
        <p role="status">Restored. Both previews show the original turn.</p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground">{impact}. Later changes may prevent a restore.</p>
          <Button size="lg" onClick={restore} disabled={busy}>
            <IconRestore aria-hidden />
            {busy ? "Restoring…" : "Restore previous version"}
          </Button>
        </div>
      )}
    </>
  );
}

type PreviewProps = { label: string; node: SavedNode; design: DesignSystem };

function Preview({ label, node, design }: PreviewProps) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [available, setAvailable] = useState(0);
  const [height, setHeight] = useState(node.height ?? 800);
  const width = specimenWidth(node);
  const scale = Math.min(1, available / width);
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
      <div
        ref={box}
        className="max-h-[51dvh] overflow-x-hidden overflow-y-auto rounded-lg bg-canvas"
      >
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
