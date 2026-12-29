import type { PageRules } from "../shared/page-rules";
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
import { DesignDNA } from "./DesignDNA";
import { api } from "./api";
import { ResponsiveDialog } from "./dialog-runtime";
import type { Room } from "./room";

type Preview = MemoryPreview & { rules: PageRules };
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
        className="sm:max-w-lg"
        description="Chat uses this file’s preferences with every agent. Explicit rules take priority over suggestions. Ask for a one-time exception in your message."
      >
        {open && <MemoryPanel {...props} />}
      </ResponsiveDialog>
    </>
  );
}

type Draft = Omit<Preference, "id"> & { id?: string };

function useMemory({ fileId, pageId, targets, message, room, layout }: Props) {
  const path = "/files/" + fileId + "/memory";
  const [query, setQuery] = useState({ pageId, targets, message, review: false });
  const [data, setData] = useState<Preview>();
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

    api<Preview>(path, { method: "POST", json: query, signal })
      .then((preview) => {
        if (!signal.aborted) {
          setData(preview);
          setBusy(false);
        }
      })
      .catch((e: Error) => {
        if (!signal.aborted) {
          setError(e.message);
          setBusy(false);
        }
      });

    return () => controller.abort();
  }, [path, query]);

  function reload(review = query.review, retain = false) {
    if (!retain) setData(undefined);

    setBusy(true);
    setDraft(undefined);
    setError("");
    setQuery({ pageId, targets, message, review });
  }

  async function save(change: MemoryChange) {
    setBusy(true);

    try {
      await api(path, { method: "PATCH", json: change });
      reload(query.review, true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const frames = query.targets.flatMap(({ id, rev }) => {
    const node = room.nodes.get(id);

    return node?.kind === "frame" && node.rev === rev ? [node] : [];
  });

  return { data, error, reload, draft, setDraft, save, busy, disabled: busy || !!error, frames };
}

function existingLayout(data: MemoryPreview, draft?: Draft): SavedPreference | undefined {
  if (!draft || draft.id || draft.rule.key !== "layout") return;

  return data.preferences.find((p) => p.rule.key === "layout" && p.pageId === draft.pageId);
}

function MemoryPanel(props: Props): ReactElement {
  const { room } = props;
  const state = useMemory(props);
  const { data, error, reload, draft, setDraft, save, disabled } = state;

  return (
    <div className="grid min-w-0 gap-4 text-xs/relaxed wrap-anywhere">
      {error && (
        <div role="alert">
          {error}{" "}
          <Button variant="secondary" onClick={() => reload()}>
            Reload memory
          </Button>
        </div>
      )}
      {!data && !error && <p role="status">Loading memory…</p>}
      {data && (
        <>
          <div hidden={!!draft}>
            <DesignDNA
              fileId={props.fileId}
              data={data}
              disabled={disabled}
              refresh={() => reload(true)}
              save={save}
              edit={setDraft}
            />
          </div>
          <SavedRules room={room} data={data} state={state} rememberLayout={!!props.layout} />
          <ContextEvidence preview={data} />
          {!draft && !error && (
            <section className="grid gap-2 border-t pt-3">
              <p className="text-muted-foreground">
                Includes this page’s description, Brand, effective rules, and the tokens and
                components they reference.
              </p>
              <Button variant="secondary" asChild>
                <a
                  download="design-rules.json"
                  href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(data.rules, null, 2))}`}
                >
                  Download page rules
                </a>
              </Button>
            </section>
          )}
        </>
      )}
    </div>
  );
}

type SavedRulesProps = {
  room: Room;
  data: Preview;
  state: ReturnType<typeof useMemory>;
  rememberLayout: boolean;
};

function SavedRules({ room, data, state, rememberLayout }: SavedRulesProps) {
  const { draft, setDraft, frames, busy, disabled, save } = state;
  const replacing = rememberLayout ? existingLayout(data, draft) : undefined;

  return (
    <section>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">
          {draft?.evidence ? "Review suggestion" : "Saved preferences"}
        </h3>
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
          disabled={disabled}
          submitLabel={
            replacing
              ? `Replace ${replacing.rule.value} preference`
              : draft.evidence
                ? "Accept preference"
                : "Save preference"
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
          edit={() => {
            const { status: _status, staleReason: _reason, ...saved } = choice;

            setDraft(saved);
          }}
          forget={() =>
            save({ version: 1, action: "forget", id: choice.id, revision: data.revision })
          }
        />
      ))}
    </section>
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

function preferenceState(choice: SavedPreference, included: boolean) {
  if (choice.staleReason) return choice.staleReason + " · Not used";

  if (included) return "In this chat";

  return choice.pageId ? "Not used on this page" : "Overridden here";
}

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
  const state = preferenceState(choice, included);
  const staleSuggestion = choice.evidence && choice.staleReason;

  return (
    <div className="mt-2 border-t pt-2">
      <div className="flex items-center justify-between gap-2">
        <p>
          <strong>{ruleLabels[rule.key]}</strong> · {rule.value}
        </p>
        {!disabled && (
          <div className="flex gap-1">
            {!staleSuggestion && (
              <Button size="sm" variant="secondary" onClick={edit}>
                Edit
              </Button>
            )}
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
      {staleSuggestion && <p>Forget this rule to review a replacement.</p>}
    </div>
  );
}

type EditorProps = {
  room: Room;
  references: RuleReferences;
  draft: Draft;
  update: (value?: Draft) => void;
  frames: (Target & { name: string })[];
  disabled: boolean;
  submitLabel: string;
  submit: () => void;
};

function outdatedSource(source: Preference["source"], room: Room): boolean {
  return !!source && room.nodes.get(source.id)?.rev !== source.rev;
}

function sourceKey(source: Preference["source"]) {
  return source ? source.id + "/" + source.rev : "";
}

function validRule(rule: DesignRule, references: RuleReferences) {
  if (typeof rule.value === "number") return rule.value > 0;

  if (rule.key === "accentColor") return /^#[0-9a-f]{6}$/i.test(rule.value);

  return ruleChoices(rule.key, references).includes(rule.value);
}

function PreferenceEditor({
  room,
  references,
  draft,
  update,
  frames,
  disabled,
  submitLabel,
  submit,
}: EditorProps): ReactElement {
  const { pages } = room;
  const options = new Map(frames.map((frame) => [sourceKey(frame), frame]));
  const { source, pageId } = draft;

  const selected = sourceKey(source);

  if (source) options.set(selected, source);

  const showSource = !draft.evidence && options.size > 0;
  const outdated = outdatedSource(source, room);
  const valid = validRule(draft.rule, references);

  return (
    <form
      className="mt-2 grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <RuleFields
        locked={!!draft.evidence}
        rule={draft.rule}
        references={references}
        change={(rule) => {
          const edited = draft.evidence && !draft.reason?.startsWith("Edited from ");
          const reason = edited
            ? ("Edited from " + draft.rule.value + " · " + (draft.reason ?? "")).slice(0, 200)
            : draft.reason;

          update({ ...draft, rule, reason });
        }}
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
      {showSource && (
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
        <Button disabled={disabled || !valid || outdated}>{submitLabel}</Button>
      </div>
    </form>
  );
}

function defaultRule(key: DesignRule["key"], references: RuleReferences): DesignRule {
  switch (key) {
    case "rowHeight":
      return { key, value: 40 };
    case "gap":
    case "textSize":
    case "cornerRadius":
      return { key, value: 16 };
    case "accentColor":
      return { key, value: "#000000" };
    default:
      return { key, value: ruleChoices(key, references)[0] ?? "" } as DesignRule;
  }
}

type RuleProps = {
  locked: boolean;
  rule: DesignRule;
  references: RuleReferences;
  change: (rule: DesignRule) => void;
};

function RuleFields({ rule, references, change, locked }: RuleProps): ReactElement {
  const choices = ruleChoices(rule.key, references);
  const keys = Object.keys(ruleLabels) as DesignRule["key"][];

  function setValue(value: string | number) {
    change({ ...rule, value } as DesignRule);
  }

  return (
    <>
      <label>
        Design rule
        <NativeSelect
          className="w-full"
          autoFocus={!locked}
          disabled={locked}
          value={rule.key}
          onChange={(event) =>
            change(defaultRule(event.target.value as DesignRule["key"], references))
          }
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
        {rule.key === "accentColor" ? (
          <Input
            autoFocus={locked}
            required
            pattern="#[a-fA-F0-9]{6}"
            value={rule.value}
            onChange={(event) => setValue(event.target.value)}
          />
        ) : typeof rule.value === "number" ? (
          <Input
            autoFocus={locked}
            type="number"
            min={1}
            max={4096}
            required
            value={rule.value || ""}
            onChange={(event) => setValue(Number(event.target.value))}
          />
        ) : (
          <NativeSelect
            className="w-full"
            value={rule.value}
            autoFocus={locked}
            disabled={!choices.length}
            onChange={(event) => setValue(event.target.value)}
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
