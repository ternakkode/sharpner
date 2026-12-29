import { useEffect, useState, type ReactElement } from "react";
import { IconAlertTriangle, IconDevices, IconFocus2 } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { reviewWidths, type FrameReview as Review, type WidthCheck } from "../shared/frame-review";
import type { CanvasNode, CommentThread } from "../shared/types";
import { api } from "./api";
import { canvasLocationUrl } from "./canvas-location";
import { navigate } from "./router";
import type { Chat, ChatContext } from "./chat";
import { DesignPreview } from "./DesignPreview";
import { ResponsiveDialog } from "./dialog-runtime";
import { FrameStates } from "./FrameStates";
import type { Room } from "./room";

type Props = {
  online: boolean;
  chat: ChatContext;
  agent: Chat;
  frame: CanvasNode;
  room: Room;
  onThread: (thread: CommentThread) => void;
};

export function FrameReview(props: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const { frame, online } = props;

  return (
    <>
      <Button
        size="icon-lg"
        variant="ghost"
        title="Review widths and states"
        aria-label="Review widths and states"
        aria-haspopup="dialog"
        disabled={!online}
        onClick={() => setOpen(true)}
      >
        <IconDevices aria-hidden />
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={frame.name}
        description="Review widths and states"
        className="sm:max-w-[min(94vw,72rem)]"
      >
        {open && <ReviewBody key={frame.rev} {...props} close={() => setOpen(false)} />}
      </ResponsiveDialog>
    </>
  );
}

type BodyProps = Props & { close: () => void };

function ReviewBody({ chat, frame, close, ...props }: BodyProps) {
  const [data, setData] = useState<Review>();
  const [error, setError] = useState("");
  const { fileId } = chat;
  const { id, rev, pageId } = frame;

  useEffect(() => {
    const controller = new AbortController();

    api<Review>("/agent/review", {
      method: "POST",
      json: { fileId, pageId, target: { id, rev } },
      signal: controller.signal,
    })
      .then((review) => {
        if (controller.signal.aborted) return;

        props.room.reviews.set(id, { rev, checks: review.checks });
        setData(review);
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) setError(e.message);
      });

    return () => controller.abort();
  }, [fileId, pageId, id, rev, props.room]);

  if (error) return <p role="alert">{error}</p>;

  if (!data) return <p role="status">Checking desktop, tablet and mobile layouts…</p>;

  const locate = (nodeId: string) => {
    const target = props.room.nodes.get(nodeId);

    if (!target) return;

    close();

    if (target.pageId === pageId) chat.focus([nodeId]);
    else
      navigate(
        canvasLocationUrl(new URL(location.href), { pageId: target.pageId, selection: [nodeId] }),
      );
  };

  return (
    <div className="grid min-w-0 gap-4 text-xs">
      <WidthReview review={data} locate={() => locate(id)} />
      <FrameStates {...props} frame={frame} links={data.links} close={close} locate={locate} />
    </div>
  );
}

type WidthProps = { review: Review; locate: () => void };

function WidthReview({ review, locate }: WidthProps) {
  const [actualSize, setActualSize] = useState(false);

  const widths = Object.entries(reviewWidths).map(([label, width]) => ({
    label,
    width,
    check: review.checks.find((check) => check.width === width)!,
  }));

  return (
    <Tabs defaultValue="Desktop" className="min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <TabsList aria-label="Frame width" className="w-full sm:w-auto">
          {widths.map(({ label, width, check }) => (
            <TabsTrigger key={label} value={label}>
              {label} <span className="max-[370px]:sr-only">{width}</span>
              {(check.unavailable || check.findings.length > 0) && (
                <IconAlertTriangle
                  className="size-3"
                  aria-label={check.unavailable ? "Untested" : "Findings"}
                />
              )}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={actualSize}
            onClick={() => setActualSize(!actualSize)}
          >
            {actualSize ? "Fit preview" : "Actual size"}
          </Button>
          <Button variant="secondary" size="sm" onClick={locate}>
            <IconFocus2 aria-hidden />
            Show on canvas
          </Button>
        </div>
      </div>
      {widths.map(({ label, width, check }) => (
        <TabsContent key={label} value={label} className="min-w-0">
          <DesignPreview
            label={label}
            node={review.node}
            viewportWidth={width}
            design={review.design}
            actualSize={actualSize}
          />
          <Findings check={check} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

type FindingsProps = { check: WidthCheck };

function Findings({ check }: FindingsProps) {
  return (
    <div className="mt-3 grid gap-1" aria-live="polite">
      <strong>Offline checks at {check.width}px</strong>
      {check.unavailable && <p>Layout untested. {check.unavailable}</p>}
      {!check.unavailable && !check.findings.length && <p>No issues detected.</p>}
      <ul className="max-h-28 overflow-auto break-words">
        {check.findings.map(({ severity, detail }, i) => (
          <li key={i}>
            {severity === "error" ? "Issue" : "Suggestion"} · {detail}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">
        Checks skip network resources and authored scripts. Long content is untested.
      </p>
    </div>
  );
}
