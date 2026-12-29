import { useEffect, useState, type ReactElement } from "react";
import { IconPhoto, IconPlus, IconTrash } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { providers, type Provider } from "../../shared/agent";
import { maxIncluded, type Reference } from "../../shared/references";
import { api } from "../api";
import { askConfirm } from "../dialog";
import { ResponsiveDialog } from "../dialog-runtime";
import { Mobbin } from "./Mobbin";
import { ReferenceForm } from "./ReferenceForm";

type Selection = { included: string[]; change: (ids: string[]) => void };
type Props = Selection & { fileId: string; provider: Provider; disabled: boolean };

export function References({ provider, disabled, ...props }: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const count = props.included.length;

  return (
    <>
      <Button
        className="ml-auto"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <IconPhoto aria-hidden /> References{count > 0 && ` · ${count}`}
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="References"
        className="sm:max-w-lg"
        description={`Include up to ${maxIncluded} examples in your next message to ${providers[provider]}. The agent gets notes, links and screenshots if supported. It’s asked to keep your styling and leave links unopened.`}
      >
        <Library {...props} />
      </ResponsiveDialog>
    </>
  );
}

type LibraryProps = Selection & { fileId: string };

function Library({ fileId, included, change }: LibraryProps) {
  const { path, items, setItems, error, setError, mobbin } = useLibrary(fileId);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"saved" | "add" | "mobbin">("saved");
  const [link, setLink] = useState("");

  function add(url: string) {
    setLink(url);
    setView("add");
  }

  function saved(item: Reference) {
    setItems([item, ...(items ?? [])]);
    setSearch("");
    setView("saved");
  }

  async function remove(item: Reference) {
    if (
      !(await askConfirm({
        title: "Delete reference?",
        message: "This removes it from this file.",
        confirm: "Delete",
        danger: true,
      }))
    )
      return;

    try {
      await api(path, { method: "POST", json: { action: "delete", id: item.id } });
      setItems((all) => all?.filter((r) => r.id !== item.id));
      change(included.filter((id) => id !== item.id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (view === "add")
    return <ReferenceForm path={path} link={link} saved={saved} cancel={() => setView("saved")} />;

  if (!items) return <p role="status">{error || "Loading references…"}</p>;

  const current = included.filter((id) => items.some((item) => item.id === id));

  const filtered = items.filter((item) =>
    [item.aspect, item.link, item.notes]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );

  return (
    <div className="grid min-w-0 gap-3 text-xs">
      <div className="flex items-center gap-2">
        {mobbin && (
          <Button
            variant="secondary"
            onClick={() => setView(view === "saved" ? "mobbin" : "saved")}
          >
            {view === "saved" ? "Find on Mobbin" : "Back to saved"}
          </Button>
        )}
        <Button className="ml-auto" onClick={() => add("")}>
          <IconPlus aria-hidden />
          Add reference
        </Button>
      </div>
      {view === "mobbin" ? (
        <Mobbin fileId={fileId} add={add} />
      ) : (
        <>
          <Input
            data-autofocus
            aria-label="Search references"
            placeholder="Search notes, links or aspects"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          {filtered.length === 0 && (
            <p className="text-muted-foreground">
              {items.length
                ? "No matching references."
                : "Add a screenshot, link or note to get started."}
            </p>
          )}
          {current.length !== included.length && (
            <Button variant="secondary" onClick={() => change(current)}>
              Remove deleted references
            </Button>
          )}
          <ul className="min-w-0 divide-y divide-border">
            {filtered.map((item) => (
              <ReferenceRow
                key={item.id}
                item={item}
                included={included}
                change={change}
                remove={remove}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

type RowProps = Selection & { item: Reference; remove: (item: Reference) => Promise<void> };

function ReferenceRow({ item, included, change, remove }: RowProps) {
  const selected = included.includes(item.id);
  const [expanded, setExpanded] = useState(false);

  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      {item.image && (
        <button
          className={expanded ? "w-full" : "w-16"}
          aria-expanded={expanded}
          aria-label={expanded ? "Shrink screenshot" : "Enlarge screenshot"}
          onClick={() => setExpanded(!expanded)}
        >
          <img
            loading="lazy"
            className={expanded ? "w-full" : "max-h-20 w-full rounded-sm object-contain"}
            alt=""
            src={`data:image/png;base64,${item.image}`}
          />
        </button>
      )}
      <div className="min-w-0 flex-1 wrap-anywhere">
        <strong className="capitalize">{item.aspect}</strong>
        {item.notes && <p className="whitespace-pre-wrap">{item.notes}</p>}
        {item.link && (
          <a
            className="text-muted-foreground underline"
            href={item.link}
            target="_blank"
            rel="noreferrer"
          >
            {item.link}
          </a>
        )}
      </div>
      <Button
        variant={selected ? "secondary" : "outline"}
        aria-pressed={selected}
        disabled={!selected && included.length >= maxIncluded}
        onClick={() =>
          change(selected ? included.filter((id) => id !== item.id) : [...included, item.id])
        }
      >
        {selected ? "Remove" : "Include"}
      </Button>
      <Button
        size="icon"
        variant="ghost"
        aria-label="Delete reference"
        onClick={() => void remove(item)}
      >
        <IconTrash aria-hidden />
      </Button>
    </li>
  );
}

function useLibrary(fileId: string) {
  const path = `/files/${fileId}/references`;
  const [items, setItems] = useState<Reference[]>();
  const [error, setError] = useState("");
  const [mobbin, setMobbin] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const options = { method: "POST", signal: controller.signal };

    api<Reference[]>(path, { ...options, json: { action: "list" } })
      .then(setItems)
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    api<{ enabled: boolean }>("/agent/mobbin", { ...options, json: { action: "status", fileId } })
      .then((result) => setMobbin(result.enabled))
      .catch(() => setMobbin(false));

    return () => controller.abort();
  }, [path, fileId]);

  return { path, items, setItems, error, setError, mobbin };
}
