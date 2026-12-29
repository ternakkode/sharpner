import { useEffect, useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import type { Layout } from "../shared/layout-exploration";
import type { Target } from "../shared/agent";
import {
  ruleChoices,
  ruleLabels,
  type DesignRule,
  type RuleReferences,
  type SavedPreference,
  type MemoryChange,
  type MemoryPreview,
  type MemoryQuery,
  type Preference,
} from "../shared/memory";
import type { Brand, Page } from "../shared/types";
import { api } from "./api";
import { ResponsiveDialog } from "./dialog-runtime";
import type { Room } from "./room";

type Props = MemoryQuery & { fileId: string; room: Room; layout?: Layout };

export function MemoryControl(props: Props): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button className="ml-auto" variant="ghost" size="sm" onClick={() => setOpen(true)}>
        {props.layout ? "Remember " + props.layout + " layout" : "Memory"}
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Memory"
        description="Chat uses this file’s preferences with every agent. Page rules override file defaults. Ask for a one-time exception in your message."
      >
        {open && <MemoryPanel {...props} />}
      </ResponsiveDialog>
    </>
  );
}

type Draft = Omit<Preference, "id"> & { id?: string };

function useMemory({ fileId, pageId, targets, message, room, layout }: Props) {
  const path = "/files/" + fileId + "/memory";
  const [query, setQuery] = useState({ pageId, targets, message });
  const [data, setData] = useState<MemoryPreview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | undefined>(
    layout
      ? {
          rule: { key: "layout", value: layout },
          origin: "member",
          pageId,
          source: null,
        }
      : undefined,
  );

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    api<MemoryPreview>(path, { method: "POST", json: query, signal })
      .then((preview) => {
        if (!signal.aborted) setData(preview);
      })
      .catch((e: Error) => {
        if (!signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [path, query]);

  function reload() {
    setData(undefined);
    setError("");
    setQuery({ pageId, targets, message });
  }

  async function save(change: MemoryChange) {
    setBusy(true);

    try {
      await api(path, { method: "PATCH", json: change });
      setDraft(undefined);
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const frames = query.targets.flatMap(({ id, rev }) => {
    const node = room.nodes.get(id);

    return node?.kind === "frame" && node.rev === rev ? [node] : [];
  });

  return { data, error, reload, draft, setDraft, save, busy, frames };
}

function existingLayout(draft?: Draft, data?: MemoryPreview): SavedPreference | undefined {
  if (!draft || draft.id || draft.rule.key !== "layout") return;

  return data?.preferences.find((p) => p.rule.key === "layout" && p.pageId === draft.pageId);
}

function MemoryPanel(props: Props): ReactElement {
  const { room } = props;
  const { data, error, reload, draft, setDraft, save, busy, frames } = useMemory(props);

  const replacing = props.layout ? existingLayout(draft, data) : undefined;

  return (
    <div className="grid min-w-0 gap-4 text-xs/relaxed wrap-anywhere">
      {error && (
        <div role="alert">
          {error}{" "}
          <Button variant="secondary" onClick={reload}>
            Reload memory
          </Button>
        </div>
      )}
      {!data && !error && <p role="status">Loading memory…</p>}
      {data && (
        <>
          <section>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">Saved preferences</h3>
              {!draft && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    setDraft({
                      rule: { key: "density", value: "compact" },
                      origin: "member",
                      pageId: null,
                      source: null,
                    })
                  }
                >
                  Add preference
                </Button>
              )}
            </div>
            {draft && (
              <PreferenceEditor
                draft={draft}
                update={setDraft}
                references={data.references}
                room={room}
                frames={[...frames, ...data.context.examples]}
                busy={busy || !!error}
                submitLabel={
                  replacing ? `Replace ${replacing.rule.value} preference` : "Save preference"
                }
                submit={() =>
                  save({
                    ...draft,
                    id: replacing?.id ?? draft.id,
                    reason: draft.reason?.trim() || undefined,
                    version: 1,
                    action: "save",
                    revision: data.revision,
                    source: draft.source && { id: draft.source.id, rev: draft.source.rev },
                  })
                }
              />
            )}
            {!draft && !data.preferences.length && (
              <p className="mt-2 text-muted-foreground">No saved preferences yet.</p>
            )}
            {data.preferences.map((choice) => (
              <PreferenceRow
                key={choice.id}
                choice={choice}
                pages={room.pages}
                included={data.context.preferences.some((p) => p.id === choice.id)}
                disabled={busy || !!draft}
                edit={() =>
                  setDraft({
                    id: choice.id,
                    rule: choice.rule,
                    pageId: choice.pageId,
                    source: choice.source,
                    reason: choice.reason,
                    origin: "member",
                  })
                }
                forget={() =>
                  save({ version: 1, action: "forget", id: choice.id, revision: data.revision })
                }
              />
            ))}
          </section>
          <ContextEvidence preview={data} />
        </>
      )}
    </div>
  );
}

type RowProps = {
  choice: SavedPreference;
  pages: Page[];
  included: boolean;
  disabled: boolean;
  edit: () => void;
  forget: () => void;
};

function PreferenceRow({
  choice,
  included,
  pages,
  disabled,
  edit,
  forget,
}: RowProps): ReactElement {
  const { rule, source, pageId, reason, origin } = choice;
  const scope = pageId
    ? (pages.find((p) => p.id === pageId)?.name ?? "Deleted page")
    : "Whole file";
  const state = choice.staleReason
    ? choice.staleReason + " · Not used"
    : included
      ? "In this chat"
      : pageId
        ? "Other page"
        : "Overridden here";

  return (
    <div className="mt-2 border-t pt-2">
      <div className="flex items-center justify-between gap-2">
        <p>
          <strong>{ruleLabels[rule.key]}</strong> · {rule.value}
        </p>
        {!disabled && (
          <div className="flex gap-1">
            <Button size="sm" variant="secondary" onClick={edit}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" onClick={forget}>
              Forget
            </Button>
          </div>
        )}
      </div>
      <p className="text-muted-foreground">
        {scope} · {state}
        {origin === "design-dna" && " · Reviewed suggestion"}
        {source && " · " + source.name + " v" + source.rev}
      </p>
      {reason && <p>{reason}</p>}
    </div>
  );
}

type EditorProps = {
  room: Room;
  references: RuleReferences;
  draft: Draft;
  update: (value?: Draft) => void;
  frames: (Target & { name: string })[];
  busy: boolean;
  submitLabel: string;
  submit: () => void;
};

function outdatedSource(source: Preference["source"], room: Room): boolean {
  return !!source && room.nodes.get(source.id)?.rev !== source.rev;
}

function PreferenceEditor({
  room,
  references,
  draft,
  update,
  frames,
  busy,
  submitLabel,
  submit,
}: EditorProps): ReactElement {
  const { pages } = room;
  const options = new Map(frames.map((frame) => [frame.id + "/" + frame.rev, frame]));
  const { source, pageId } = draft;

  const selected = source ? source.id + "/" + source.rev : "";

  if (source) options.set(selected, source);

  const outdated = outdatedSource(draft.source, room);
  const rule = draft.rule;
  const valid =
    rule.key === "rowHeight"
      ? rule.value > 0
      : ruleChoices(rule.key, references).includes(rule.value);

  return (
    <form
      className="mt-2 grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <RuleFields
        rule={draft.rule}
        references={references}
        change={(rule) => update({ ...draft, rule })}
      />
      <label>
        Apply to
        <NativeSelect
          className="w-full"
          value={pageId ?? ""}
          onChange={(event) => update({ ...draft, pageId: event.target.value || null })}
        >
          <NativeSelectOption value="">Whole file</NativeSelectOption>
          {pageId && !pages.some((p) => p.id === pageId) && (
            <NativeSelectOption value={pageId} disabled>
              Deleted page
            </NativeSelectOption>
          )}
          {pages.map((page) => (
            <NativeSelectOption key={page.id} value={page.id}>
              {page.name} only
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      {!!options.size && (
        <label>
          Source frame
          <NativeSelect
            className="w-full"
            value={selected}
            onChange={(event) =>
              update({ ...draft, source: options.get(event.target.value) ?? null })
            }
          >
            <NativeSelectOption value="">No frame</NativeSelectOption>
            {[...options].map(([key, frame]) => (
              <NativeSelectOption key={key} value={key} disabled={key === selected && outdated}>
                {frame.name} v{frame.rev}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
      )}
      {outdated && (
        <p role="alert">Choose a current frame or remove the source to use this rule.</p>
      )}
      <Input
        aria-label="Reason"
        placeholder="Why this rule? (optional)"
        maxLength={200}
        value={draft.reason ?? ""}
        onChange={(event) => update({ ...draft, reason: event.target.value || undefined })}
      />
      <div className="flex justify-end gap-1">
        <Button type="button" variant="ghost" onClick={() => update()}>
          Cancel
        </Button>
        <Button disabled={busy || !valid || outdated}>{submitLabel}</Button>
      </div>
    </form>
  );
}

type RuleProps = {
  rule: DesignRule;
  references: RuleReferences;
  change: (rule: DesignRule) => void;
};

function RuleFields({ rule, references, change }: RuleProps): ReactElement {
  const choices = ruleChoices(rule.key, references);
  const keys = Object.keys(ruleLabels) as DesignRule["key"][];

  function select(key: DesignRule["key"], value?: string) {
    if (key === "rowHeight") change({ key, value: Number(value ?? 40) });
    else change({ key, value: value ?? ruleChoices(key, references)[0] ?? "" } as DesignRule);
  }

  return (
    <>
      <label>
        Design rule
        <NativeSelect
          className="w-full"
          value={rule.key}
          onChange={(event) => select(event.target.value as DesignRule["key"])}
        >
          {keys.map((key) => (
            <NativeSelectOption key={key} value={key}>
              {ruleLabels[key]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <label>
        Value
        {rule.key === "rowHeight" ? (
          <Input
            type="number"
            min={1}
            max={4096}
            required
            value={rule.value || ""}
            onChange={(event) => select(rule.key, event.target.value)}
          />
        ) : (
          <NativeSelect
            className="w-full"
            value={rule.value}
            disabled={!choices.length}
            onChange={(event) => select(rule.key, event.target.value)}
          >
            {!choices.includes(rule.value) && (
              <NativeSelectOption disabled value={rule.value}>
                {rule.value ? "Missing · " + rule.value : "No matching tokens or components"}
              </NativeSelectOption>
            )}
            {choices.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </label>
    </>
  );
}

function brandText(brand?: Brand): string {
  return brand
    ? [brand.name, brand.guidelines, ...brand.voice, brand.logoUrl].filter(Boolean).join(" · ")
    : "";
}

type EvidenceProps = { preview: MemoryPreview };

function ContextEvidence({ preview }: EvidenceProps): ReactElement {
  const {
    context,
    definitions,
    references: { tokens },
  } = preview;
  const { brand, library, catalog, examples } = context;

  return (
    <section className="grid gap-2 border-t pt-3">
      <h3 className="font-medium">What guides this chat</h3>
      <p className="text-muted-foreground">
        Based on this page and message. Chat checks again when you send.
      </p>
      {brandText(brand) && <p>Brand · {brandText(brand)}</p>}
      {library && (
        <p>Library · {[library.name, brandText(library.brand)].filter(Boolean).join(" · ")}</p>
      )}
      <details>
        <summary className="cursor-pointer">
          Components ({catalog.length}) · Tokens ({tokens.length})
        </summary>
        {catalog.map((entry) => (
          <p key={entry.tag} className="mt-1">
            {entry.tag}
            {definitions.includes(entry.tag) && " · Definition included"}
            {entry.usage && <span className="block text-muted-foreground">{entry.usage}</span>}
          </p>
        ))}
        {context.omitted > 0 && <p>{context.omitted} more outside the context limit</p>}
        <p className="mt-1 text-muted-foreground">{tokens.join(", ")}</p>
      </details>
      <p>Approved frames · Read only</p>
      {!examples.length && (
        <p className="text-muted-foreground">No unchanged approved examples included.</p>
      )}
      {examples.map((example) => (
        <details key={example.id}>
          <summary className="cursor-pointer">
            {example.name} v{example.rev} · {example.page} · {example.width}px
          </summary>
          <p className="text-muted-foreground">
            Approved {new Date(example.approvedAt).toLocaleDateString()} · {example.reason}
          </p>
          <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
            {example.source}
            {example.truncated && "…"}
          </pre>
        </details>
      ))}
    </section>
  );
}
