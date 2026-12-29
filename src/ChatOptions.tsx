import { useEffect, useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  providers,
  type AgentOption,
  type AgentOptions,
  type AgentSettings,
  type Provider,
} from "../shared/agent";
import { api } from "./api";
import { ResponsiveDialog } from "./dialog-runtime";

type Props = {
  fileId: string;
  provider: Provider;
  settings: AgentSettings;
  change: (next: AgentSettings) => void;
  disabled: boolean;
};

export function ChatOptions(props: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const { model, effort } = props.settings;
  const label =
    model || effort ? [model ?? "Default", effort ?? "Default"].join(" · ") : "Model & effort";

  return (
    <>
      <Button
        type="button"
        className="min-w-0 shrink"
        variant="ghost"
        size="sm"
        aria-label={`Model & effort, ${model ?? "Default"}, ${effort ?? "Default"}`}
        title={label}
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      >
        <span className="truncate">{label}</span>
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Model & effort"
        description={`Choose how ${providers[props.provider]} answers in this chat. Settings are saved with the reply.`}
      >
        {open && <Selectors {...props} />}
      </ResponsiveDialog>
    </>
  );
}

function Selectors({ fileId, provider, settings, change, disabled }: Props) {
  const [options, setOptions] = useState<AgentOptions>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const { model, effort } = settings;

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    setError("");
    setLoading(true);
    api<AgentOptions>("/agent/options", {
      method: "POST",
      json: { fileId, provider, model },
      signal,
    })
      .then((result) => {
        if (!signal.aborted) setOptions(result);
      })
      .catch((e: Error) => {
        if (!signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [fileId, provider, model]);

  return (
    <div className="grid gap-3 text-xs">
      <Choice
        label="Model"
        value={model}
        options={options?.models}
        disabled={disabled || !options}
        ready={!error && !loading}
        change={(next) => change({ model: next })}
      />
      <Choice
        label="Effort"
        value={effort}
        options={options?.efforts}
        disabled={disabled || loading || !!error}
        ready={!error && !loading}
        change={(next) => change({ model, effort: next })}
      />
      {loading && <p role="status">Loading choices from {providers[provider]}…</p>}
      {error && <p role="alert">{error}</p>}
      {(model || effort) && (
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => change({})}>
          Use defaults
        </Button>
      )}
      <p className="text-muted-foreground">
        The CLI may keep this chat, design source, drafts and references even after deletion in
        Sharpner.
      </p>
    </div>
  );
}

type ChoiceProps = {
  label: string;
  value?: string;
  options?: AgentOption[];
  disabled: boolean;
  ready: boolean;
  change: (next?: string) => void;
};

function Choice({ label, value, options = [], disabled, ready, change }: ChoiceProps) {
  const list = options.filter((item) => item.value !== "default");
  const missing = value && !list.some((item) => item.value === value);

  return (
    <label className="grid min-w-0 gap-1">
      {label}
      <NativeSelect
        className="w-full"
        value={value ?? ""}
        disabled={disabled || (!list.length && !value)}
        onChange={(event) => change(event.target.value || undefined)}
      >
        <NativeSelectOption value="">Default</NativeSelectOption>
        {missing && (
          <NativeSelectOption disabled value={value}>
            {value}
          </NativeSelectOption>
        )}
        {list.map((item) => (
          <NativeSelectOption key={item.value} value={item.value}>
            {item.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {ready && !list.length && <span>Only the default is available.</span>}
      {ready && missing && <span role="alert">Choose an available option or Default.</span>}
    </label>
  );
}
