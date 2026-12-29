import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { aspects, maxLink, maxNotes, type Reference } from "../../shared/references";
import { api } from "../api";
import { imageTypes, screenshot } from "./screenshot";

type Props = { path: string; link: string; saved: (item: Reference) => void; cancel: () => void };

export function ReferenceForm({ path, link, saved, cancel }: Props): ReactElement {
  const [image, setImage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    if (busy) return;

    setBusy(true);
    setError("");

    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function upload(file: File) {
    void run(async () => setImage(await screenshot(file)));
  }

  function save(form: FormData) {
    void run(async () => {
      const item = await api<Reference>(path, {
        method: "POST",
        json: { action: "add", ...Object.fromEntries(form), image },
      });

      saved(item);
    });
  }

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save(new FormData(e.currentTarget));
      }}
      onPaste={(e) => {
        const file = e.clipboardData.files[0];

        if (!file) return;

        e.preventDefault();
        upload(file);
      }}
    >
      {!image && (
        <label className="grid gap-1">
          Upload or paste a screenshot
          <Input
            type="file"
            accept={imageTypes.join(",")}
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];

              if (file) upload(file);

              e.target.value = "";
            }}
          />
        </label>
      )}
      {image && (
        <div className="grid justify-items-center gap-1">
          <img
            className="max-h-44 object-contain"
            src={`data:image/png;base64,${image}`}
            alt="Reference preview"
          />
          <Button type="button" variant="ghost" onClick={() => setImage(null)}>
            Remove screenshot
          </Button>
        </div>
      )}
      <ReferenceDetails link={link} />
      {error && <p role="alert">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <Button disabled={busy}>Save reference</Button>
      </div>
    </form>
  );
}

function ReferenceDetails({ link }: Pick<Props, "link">) {
  return (
    <>
      <label className="grid gap-1">
        Link
        <Input
          type="url"
          name="link"
          defaultValue={link}
          placeholder="https://…"
          maxLength={maxLink}
        />
      </label>
      <label className="grid gap-1">
        Notes
        <Textarea
          name="notes"
          autoFocus
          maxLength={maxNotes}
          placeholder="Keep the issue list visible while reading details."
        />
      </label>
      <label className="flex items-center gap-2">
        Borrow
        <NativeSelect name="aspect">
          {aspects.map((name) => (
            <NativeSelectOption key={name} value={name}>
              {name[0].toUpperCase() + name.slice(1)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
    </>
  );
}
