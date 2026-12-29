import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import type { Exploration, Layout } from "../shared/layout-exploration";
import type { ChatTurn, Provider, Target } from "../shared/agent";
import { api } from "./api";
import { ResponsiveDialog } from "./dialog-runtime";

type Request = ChatTurn & {
  fileId: string;
  provider: Provider;
  targets: Target[];
  referenceIds?: string[];
};
type Applied = {
  notice?: string;
  summary: string;
  created: string[];
  layout: Layout;
  screenshot: string;
};
export type Review = Exploration & { decide: (index: number | null) => void; existing: boolean };
const path = "/agent/layouts";

export async function exploreLayouts(
  request: Request,
  signal: AbortSignal,
  show: (review: Review | null) => void,
): Promise<Applied | null> {
  const result = await api<Exploration>(path, {
    method: "POST",
    json: { ...request, action: "explore" },
    signal,
  });
  const choice = { id: result.id, fileId: request.fileId };
  const index = await new Promise<number | null>((resolve) => {
    const cancel = () => decide(null);
    const timer = setTimeout(cancel, result.expiresAt - Date.now());
    const decide = (index: number | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      resolve(index);
    };

    if (signal.aborted) return decide(null);

    signal.addEventListener("abort", cancel, { once: true });
    show({ ...result, existing: !!request.targets.length, decide });
  });

  show(null);

  if (index === null) {
    if (Date.now() >= result.expiresAt) throw new Error("Previews expired. Explore again.");

    await api(path, { method: "POST", json: { ...choice, action: "cancel" }, keepalive: true });

    return null;
  }

  const { layout, screenshot } = result.options[index]!;
  const { created, summary, notice } = await api<{
    notice?: string;
    summary: string;
    created: string[];
  }>(path, {
    method: "POST",
    json: { ...choice, action: "choose", index },
    signal,
  });

  return { created, layout, screenshot, summary, notice };
}

type Props = { review: Review; opener: HTMLElement | null };

export function ExploreLayouts({ review, opener }: Props): ReactElement {
  const [index, setIndex] = useState(0);
  const option = review.options[index]!;
  const cancel = () => review.decide(null);

  return (
    <ResponsiveDialog
      open
      opener={opener}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      title="Explore layouts"
      description={`${review.name} · ${review.width}px · ${review.existing ? "Updates this frame in place" : "Creates one frame"}`}
      className="sm:max-w-[min(94vw,64rem)]"
      footer={
        <>
          <Button variant="ghost" onClick={cancel}>
            Cancel
          </Button>
          <Button onClick={() => review.decide(index)}>Apply {option.layout}</Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3 text-xs/relaxed">
        <div className="well flex w-fit gap-1 rounded-lg p-1" role="group" aria-label="Layouts">
          {review.options.map(({ layout }, i) => (
            <Button
              key={layout}
              variant={index === i ? "secondary" : "ghost"}
              data-autofocus={i === 0 || undefined}
              aria-pressed={index === i}
              onClick={() => setIndex(i)}
              className="capitalize"
            >
              {layout}
            </Button>
          ))}
        </div>
        <div className="max-h-[50dvh] overflow-auto rounded-md border bg-muted" key={index}>
          <img
            className="mx-auto max-w-full"
            alt={`${option.layout} layout preview`}
            src={`data:image/jpeg;base64,${option.screenshot}`}
          />
        </div>
        <div aria-live="polite" className="wrap-anywhere">
          <p>{option.tradeoff}</p>
          {option.advice && <p className="text-muted-foreground">{option.advice}</p>}
          {review.imagesSkipped && (
            <p>The agent accepts text only. Reference screenshots were skipped.</p>
          )}
        </div>
      </div>
    </ResponsiveDialog>
  );
}
