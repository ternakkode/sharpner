import { useEffect, useState, type ReactElement } from "react";
import { IconDownload } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { maxTargets } from "../shared/agent";
import type { Flow } from "../shared/flow";
import type { CanvasNode } from "../shared/types";
import type { NotesRequest, NotesSnapshot } from "../worker/implementation-notes";
import { api } from "./api";
import { ResponsiveDialog } from "./dialog-runtime";
import { markdown, prepareNotes, type Notes } from "./implementation-notes";
import type { Room } from "./room";

type Props = {
  fileId: string;
  room: Room;
  selected: CanvasNode[];
  open: boolean;
  onClose: () => void;
};

export function ImplementationNotes({ open, onClose, ...props }: Props): ReactElement {
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Implementation notes"
      description="Download the current revision with HTML, design rules and checks. Review the source before sharing."
    >
      {open && <Snapshot {...props} />}
    </ResponsiveDialog>
  );
}

type SelectionProps = Pick<Props, "fileId" | "room" | "selected">;

function Snapshot({ fileId, room, selected }: SelectionProps) {
  const [selection] = useState(selected);
  const [flow, setFlow] = useState<Flow | null>();
  const [useFlow, setUseFlow] = useState(!selection.length);
  const [error, setError] = useState("");
  const path = "/files/" + fileId;

  useEffect(() => {
    const controller = new AbortController();

    api<Flow | null>(path + "/flow", { signal: controller.signal })
      .then(setFlow)
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [path]);

  if (error) return <p role="alert">{error}</p>;

  if (flow === undefined) return <p role="status">Loading flow…</p>;

  if (!selection.length && !flow)
    return (
      <p role="status">Select approved frames on the canvas or save a prototype flow first.</p>
    );

  return (
    <div className="grid min-w-0 gap-3 text-xs">
      {flow && selection.length > 0 && (
        <NativeSelect
          className="w-full min-w-0"
          aria-label="Include in notes"
          data-autofocus
          value={useFlow ? "flow" : "selection"}
          onChange={(event) => setUseFlow(event.target.value === "flow")}
        >
          <NativeSelectOption value="selection">Selection ({selection.length})</NativeSelectOption>
          <NativeSelectOption value="flow">Flow · {flow.name}</NativeSelectOption>
        </NativeSelect>
      )}
      {useFlow && flow ? (
        <Preview key="flow" path={path} room={room} request={{ flowRevision: flow.revision }} />
      ) : (
        <Selected path={path} room={room} selection={selection} />
      )}
    </div>
  );
}

type PreviewProps = { path: string; room: Room; request: NotesRequest };
type SelectedProps = Pick<PreviewProps, "path" | "room"> & { selection: CanvasNode[] };

function Selected({ path, room, selection }: SelectedProps) {
  if (
    selection.length > maxTargets ||
    selection.some((n) => n.kind !== "frame" || !room.approvals.has(n.id))
  )
    return <p role="status">Select up to {maxTargets} approved frames only.</p>;

  const targets = selection.map(({ id, rev }) => ({ id, rev }));

  return <Preview path={path} room={room} request={{ pageId: selection[0]!.pageId, targets }} />;
}

function Preview({ path, room, request }: PreviewProps) {
  const [notes, setNotes] = useState<Notes>();
  const [error, setError] = useState("");
  const [query] = useState(request);

  useEffect(() => {
    const controller = new AbortController();

    api<NotesSnapshot>(path + "/implementation-notes", {
      method: "POST",
      json: query,
      signal: controller.signal,
    })
      .then((result) => setNotes(prepareNotes(result, room.reviews)))
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [query, path, room]);

  if (error) return <p role="alert">{error}</p>;

  if (!notes) return <p role="status">Preparing notes…</p>;

  if (
    notes.frames.some(
      (f) =>
        room.nodes.get(f.id)?.rev !== f.rev ||
        room.approvals.get(f.id)?.approvedAt !== f.approvedAt,
    )
  )
    return <p role="alert">A frame or approval changed. Reopen implementation notes.</p>;

  return (
    <>
      {notes.flow && (
        <strong className="break-all">
          {notes.flow.name} · Revision {notes.flow.revision}
        </strong>
      )}
      <ul className="max-h-[32dvh] divide-y overflow-y-auto">
        {notes.frames.map((f) => (
          <li key={f.id} className="py-2">
            <div className="flex items-baseline justify-between gap-2">
              <strong className="break-all">{f.name}</strong>
              <span className="shrink-0 text-muted-foreground">
                {f.viewport.width} × {f.viewport.height ?? "auto"} · r{f.rev}
              </span>
            </div>
            {f.changedSinceApproval && <p className="text-destructive">Changed since approval</p>}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Width checks come from this session. Missing checks are marked untested.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => download(notes, "md")}>
          <IconDownload aria-hidden />
          Markdown
        </Button>
        <Button variant="secondary" onClick={() => download(notes, "json")}>
          <IconDownload aria-hidden />
          JSON
        </Button>
      </div>
    </>
  );
}

function download(notes: Notes, format: "md" | "json") {
  const json = format === "json";
  const text = json ? JSON.stringify(notes, null, 2) : markdown(notes);
  const blob = new Blob([text], {
    type: json ? "application/json" : "text/markdown;charset=utf-8",
  });
  const link = document.createElement("a");

  link.download = `implementation-notes-r${notes.contextRevision}.${format}`;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
