import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { maxQuery, type ScreenLink } from "../../shared/references";
import { api } from "../api";

type Props = { fileId: string; add: (link: string) => void };

export function Mobbin({ fileId, add }: Props): ReactElement {
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState("web");
  const [screens, setScreens] = useState<ScreenLink[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function search() {
    setBusy(true);
    setError("");
    setScreens(undefined);

    try {
      const result = await api<{ screens?: ScreenLink[] }>("/agent/mobbin", {
        method: "POST",
        json: { action: "search", fileId, query, platform },
      });

      if (!result.screens) throw new Error("Mobbin is unavailable.");

      setScreens(result.screens);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();

        if (!busy) void search();
      }}
    >
      <p>Search sends only the query and platform to Mobbin. Your plan’s API charges may apply.</p>
      <div className="flex gap-2">
        <Input
          aria-label="Screen to find"
          placeholder="Issue list with a details pane"
          maxLength={maxQuery}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <NativeSelect
          aria-label="Platform"
          className="shrink-0"
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
        >
          <NativeSelectOption value="web">Web</NativeSelectOption>
          <NativeSelectOption value="ios">iOS</NativeSelectOption>
        </NativeSelect>
      </div>
      <Button disabled={!query.trim()} aria-disabled={busy}>
        {busy ? "Searching…" : "Search Mobbin"}
      </Button>
      {error && <p role="alert">{error}</p>}
      {screens?.length === 0 && <p role="status">No screens found. Try another description.</p>}
      {screens?.map(({ app, link }) => (
        <div key={link} className="flex items-center justify-between gap-2">
          <a className="truncate underline" target="_blank" rel="noreferrer" href={link}>
            {app} on Mobbin ↗
          </a>
          <Button type="button" variant="secondary" onClick={() => add(link)}>
            Use link
          </Button>
        </div>
      ))}
    </form>
  );
}
