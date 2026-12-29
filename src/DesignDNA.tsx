import { useState, type ComponentProps, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sameRule, topic, type Suggestion } from "../shared/design-dna";
import {
  ruleLabels,
  type MemoryChange,
  type MemoryPreview,
  type Preference,
} from "../shared/memory";
import type { Reference } from "../shared/references";
import { api } from "./api";
import { inspectScreenshot } from "./screenshot-dna";

type Props = {
  fileId: string;
  data: MemoryPreview;
  disabled: boolean;
  refresh: () => void;
  save: (change: MemoryChange) => void;
  edit: (choice: Omit<Preference, "id">) => void;
};

export function DesignDNA({ fileId, data, disabled, refresh, save, edit }: Props): ReactElement {
  const [pixels, setPixels] = useState<Suggestion[]>([]);
  const { suggestions, revision, declined = [] } = data;
  const stamp = { version: 1, revision } as const;

  if (!suggestions)
    return (
      <Button variant="outline" disabled={disabled} onClick={refresh}>
        Review Design DNA
      </Button>
    );

  const candidates = [
    ...suggestions,
    ...pixels.filter((p) => !suggestions.some((s) => topic(s.rule) === topic(p.rule))),
  ];

  const visible = candidates.filter(
    (s) =>
      !data.preferences.some((p) => p.pageId === null && topic(p.rule) === topic(s.rule)) &&
      !declined.some((r) => sameRule(r, s.rule)),
  );

  const missing = [
    ["Type", "bodyFont", "headingFont", "textSize"],
    ["Color", "primaryColor"],
    ["Spacing", "spacing"],
    ["Radius", "radius"],
    ["Density", "density"],
    ["Layout", "layout"],
    ["Primary action", "primaryAction"],
  ]
    .filter(([, ...keys]) => !candidates.some((s) => keys.includes(topic(s.rule))))
    .map(([label]) => label);

  return (
    <section aria-label="Design DNA" className="grid min-w-0 gap-2">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">Design DNA</h3>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={refresh}>
          Refresh
        </Button>
      </div>
      <p className="text-muted-foreground">
        Review file definitions and patterns in up to eight approved frames and eight drafts in
        scope. Edit to limit a rule to one page.
      </p>
      <Screenshots fileId={fileId} change={setPixels} disabled={disabled} />
      <p role="status">
        {visible.length
          ? visible.length +
            (visible.length === 1 ? " suggestion" : " suggestions") +
            " for the whole file"
          : "No new suggestions."}
      </p>
      {visible.map((suggestion) => (
        <SuggestionRow
          key={suggestion.rule.key}
          suggestion={suggestion}
          fileId={fileId}
          disabled={disabled}
          save={save}
          edit={edit}
          stamp={stamp}
        />
      ))}
      {!!missing.length && (
        <p className="text-muted-foreground">
          Insufficient evidence for {missing.join(", ").toLowerCase()}.
        </p>
      )}
      {!!declined.length && (
        <details>
          <summary className="cursor-pointer">Declined ({declined.length})</summary>
          {declined.map((rule) => (
            <div key={JSON.stringify(rule)} className="mt-1 flex items-center justify-between">
              {ruleLabels[rule.key]} · {rule.value}
              <Button
                size="sm"
                variant="secondary"
                disabled={disabled}
                onClick={() => save({ ...stamp, action: "restore", rule })}
              >
                Restore
              </Button>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}

type SampleProps = { suggestion: Suggestion };

type SourceProps = SampleProps & Pick<Props, "fileId">;
type RowProps = SourceProps &
  Pick<Props, "disabled" | "edit" | "save"> & { stamp: Pick<MemoryChange, "version" | "revision"> };

function SuggestionRow({ suggestion, fileId, disabled, edit, save, stamp }: RowProps) {
  const { rule, evidence, reason } = suggestion;
  const choice = {
    rule,
    evidence,
    reason,
    pageId: null,
    source: null,
    origin: "design-dna",
  } as const;
  const label = ruleLabels[rule.key];

  return (
    <section
      aria-label={label}
      className="grid grid-cols-[3.5rem_1fr] items-start gap-x-3 gap-y-2 border-t pt-3 pb-1"
    >
      <Sample suggestion={suggestion} />
      <div className="min-w-0">
        <strong>{label}</strong> · {rule.value}
        {suggestion.sample && <p>{suggestion.sample}</p>}
        <p className="text-muted-foreground">{reason}</p>
        <Sources fileId={fileId} suggestion={suggestion} />
      </div>
      <div className="col-span-2 flex flex-wrap justify-end gap-1 [&_button]:max-sm:min-h-9">
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => save({ ...stamp, action: "decline", rule })}
        >
          Decline<span className="sr-only"> {label}</span>
        </Button>
        <Button variant="secondary" disabled={disabled} onClick={() => edit(choice)}>
          Edit<span className="sr-only"> {label}</span>
        </Button>
        <Button disabled={disabled} onClick={() => save({ ...stamp, action: "save", ...choice })}>
          Accept<span className="sr-only"> {label}</span>
        </Button>
      </div>
    </section>
  );
}

function Sources({ fileId, suggestion }: SourceProps) {
  if (suggestion.evidence.kind === "screenshot")
    return (
      <a className="underline" href="#dna-screenshot">
        Selected screenshot
      </a>
    );

  return (
    <div className="flex flex-wrap gap-x-2">
      {suggestion.links.map((link) => {
        const query = new URLSearchParams();

        if (link.pageId) query.set("page", link.pageId);

        if (link.nodeId) query.set("node", link.nodeId);

        return (
          <a
            className="underline"
            key={link.nodeId ?? link.fileId}
            target="_blank"
            rel="noreferrer"
            href={"/f/" + (link.fileId ?? fileId) + "?" + query}
          >
            {link.name}
          </a>
        );
      })}
    </div>
  );
}

function rowGap(value: string) {
  if (Number(value)) return Number(value) / 6;

  return value === "compact" ? 3 : value === "comfortable" ? 6 : 9;
}

function Sample({ suggestion: { rule, sample } }: SampleProps) {
  const key = topic(rule);
  const value = sample ?? String(rule.value);
  const length =
    typeof rule.value === "number"
      ? Math.min(rule.value, 40)
      : /^\d*\.?\d+(px|rem)$/.test(value)
        ? value
        : undefined;

  if (value.includes("var(") || ((key === "spacing" || key === "radius") && !length))
    return <span className="text-muted-foreground">No preview</span>;

  return sampleContent(key, value, length, sample);
}

function Swatch({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      aria-hidden
      className={cn(
        "flex h-11 items-center justify-center overflow-hidden rounded-md bg-muted",
        className,
      )}
      {...props}
    />
  );
}

function sampleContent(key: string, value: string, length?: number | string, sample?: string) {
  switch (key) {
    case "primaryColor":
      return <Swatch className="border" style={{ backgroundColor: value }} />;
    case "headingFont":
    case "bodyFont":
    case "textSize":
      return (
        <Swatch
          className="text-xl"
          style={{ fontFamily: sample, fontSize: key === "textSize" ? length : undefined }}
        >
          Aa
        </Swatch>
      );
    case "spacing":
      return (
        <Swatch style={{ gap: length }}>
          <div className="h-5 w-2 bg-foreground" />
          <div className="h-5 w-2 bg-foreground" />
        </Swatch>
      );
    case "radius":
      return (
        <Swatch>
          <div className="size-8 border-2 border-foreground" style={{ borderRadius: length }} />
        </Swatch>
      );
    case "rowHeight":
    case "density":
      return (
        <Swatch className="flex-col" style={{ gap: rowGap(value) }}>
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-1 w-8 bg-foreground" />
          ))}
        </Swatch>
      );
    case "layout":
      return (
        <Swatch>
          <div className={"grid w-9 gap-1 " + (value === "table" ? "" : "grid-cols-2")}>
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-1 rounded-sm bg-foreground" />
            ))}
          </div>
        </Swatch>
      );
    default:
      return (
        <Swatch>
          <span className="rounded bg-foreground px-2 text-background">Go</span>
        </Swatch>
      );
  }
}

type PickerProps = Pick<Props, "fileId" | "disabled"> & { change: (data: Suggestion[]) => void };

function Screenshots({ fileId, change, disabled }: PickerProps) {
  const [items, setItems] = useState<Reference[]>();
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");

    try {
      await task();
    } catch {
      setError("Screenshot unavailable. Check References and refresh.");
    } finally {
      setBusy(false);
    }
  }

  async function list() {
    const references = await api<Reference[]>("/files/" + fileId + "/references", {
      method: "POST",
      json: { action: "list" },
    });

    setItems(references.filter((i) => i.image));
  }

  async function analyze(item: Reference) {
    const result = await inspectScreenshot(item);

    setSelected(item.id);
    change(result);

    if (!result.length) setError("No clear accent or repeated rows in this image.");
  }

  return (
    <div className="grid gap-2 rounded-md bg-muted p-2" id="dna-screenshot">
      <p>
        Choose your own UI from References. Analysis stays in this browser. Chat receives accepted
        rules only.
      </p>
      {!items && (
        <Button variant="secondary" onClick={() => run(list)} disabled={busy || disabled}>
          Choose a screenshot
        </Button>
      )}
      {items?.length === 0 && <p>Add a screenshot in Chat → References first.</p>}
      {!!items?.length && (
        <>
          <div className="grid grid-cols-3 gap-2">
            {items.map((item, i) => (
              <button
                key={item.id}
                disabled={busy || disabled}
                className="rounded border-2 border-transparent aria-pressed:border-foreground focus-visible:outline-2"
                aria-pressed={selected === item.id}
                onClick={() => run(() => analyze(item))}
              >
                <img
                  className="h-16 w-full object-contain"
                  src={"data:image/png;base64," + item.image}
                  alt={"Analyze screenshot " + (i + 1) + " " + item.notes.slice(0, 40)}
                />
              </button>
            ))}
          </div>
          <p>
            Pixel estimates may reflect resizing. Font and token names, exact spacing and radii are
            unavailable. File evidence takes priority.
          </p>
        </>
      )}
      {error && <p role="status">{error}</p>}
    </div>
  );
}
