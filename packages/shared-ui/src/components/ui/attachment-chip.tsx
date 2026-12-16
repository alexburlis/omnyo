import type { ComponentPropsWithoutRef, MouseEvent, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { FOCUS_RING_CLASS } from "./focus-ring";
import { Icon } from "./icon";
import { Progress } from "./progress";

export type AttachmentStatus =
  | { phase: "ready" }
  /** `progress` is 0 to 100. Leave it out when the size is unknown. */
  | { phase: "uploading"; progress?: number }
  | { phase: "failed"; message: string; onRetry?: () => void };

const READY: AttachmentStatus = { phase: "ready" };

/** One file waiting to be sent: what it is, how its upload went, and a way out. */
export function AttachmentChip({
  name,
  detail,
  thumbnailSrc,
  status = READY,
  disabled = false,
  onRemove,
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"span">, "children"> & {
  name: string;
  /** Usually the size, such as "2.4 MB". */
  detail?: string;
  thumbnailSrc?: string;
  status?: AttachmentStatus;
  disabled?: boolean;
  onRemove?: () => void;
}) {
  const failed = status.phase === "failed";

  /** Retry disappears once pressed, so focus moves to the chip first. */
  function retry(event: MouseEvent<HTMLButtonElement>) {
    if (status.phase !== "failed") return;

    event.currentTarget
      .closest<HTMLElement>("[data-slot=attachment-chip]")
      ?.focus();
    status.onRetry?.();
  }

  return (
    <span
      data-slot="attachment-chip"
      data-phase={status.phase}
      tabIndex={-1}
      className={cn(
        "relative inline-flex min-w-0 items-center gap-2 overflow-hidden rounded-lg border bg-surface-raised px-1 text-xs text-foreground shadow-xs",
        FOCUS_RING_CLASS,
        failed
          ? "min-h-8 max-w-80 border-destructive/40 py-1 pointer-coarse:min-h-10"
          : "h-8 max-w-64 border-border pointer-coarse:h-10",
        className,
      )}
      {...props}
    >
      <AttachmentGlyph status={status} thumbnailSrc={thumbnailSrc} />
      <span className={failed ? "flex min-w-0 flex-col" : "contents"}>
        <span className="truncate" title={name}>
          {name}
        </span>
        <AttachmentDetail status={status} detail={detail} />
      </span>
      <span role="status" className="sr-only">
        {failed ? `${name}: ${status.message}` : null}
      </span>
      <span className="ml-auto flex shrink-0 items-center">
        {failed && status.onRetry !== undefined ? (
          <Button
            type="button"
            variant="soft"
            size="xs"
            aria-label={`Retry upload of ${name}`}
            disabled={disabled}
            onClick={retry}
            className="mr-0.5"
          >
            Retry
          </Button>
        ) : null}
        {onRemove === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={
              status.phase === "uploading"
                ? `Cancel upload of ${name}`
                : `Remove ${name}`
            }
            disabled={disabled}
            onClick={onRemove}
            className="text-muted-foreground"
          >
            <Icon name="X" aria-hidden="true" />
          </Button>
        )}
      </span>
      {status.phase === "uploading" ? (
        <Progress
          aria-label={`Uploading ${name}`}
          value={status.progress ?? null}
          className="absolute inset-x-0 bottom-0 h-0.5 rounded-none bg-transparent"
        />
      ) : null}
    </span>
  );
}

function AttachmentGlyph({
  status,
  thumbnailSrc,
}: {
  status: AttachmentStatus;
  thumbnailSrc: string | undefined;
}) {
  if (status.phase !== "failed" && thumbnailSrc !== undefined) {
    return (
      <img
        src={thumbnailSrc}
        alt=""
        decoding="async"
        className={cn(
          "size-6 shrink-0 rounded-md border border-border-hairline object-cover",
          status.phase === "uploading" && "opacity-50",
        )}
      />
    );
  }

  return (
    <span
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md",
        status.phase === "failed"
          ? "bg-destructive/10 text-destructive-text"
          : "bg-state-hover text-muted-foreground",
      )}
    >
      <Icon
        name={status.phase === "failed" ? "AlertCircle" : "File"}
        aria-hidden="true"
        className="size-3.5"
      />
    </span>
  );
}

function AttachmentDetail({
  status,
  detail,
}: {
  status: AttachmentStatus;
  detail: string | undefined;
}) {
  let text: ReactNode;

  switch (status.phase) {
    case "ready":
      text = detail;
      break;
    case "uploading":
      text =
        status.progress === undefined
          ? "Uploading"
          : `${String(Math.round(status.progress))}%`;
      break;
    case "failed":
      text = status.message;
      break;
  }

  if (text === undefined) return null;

  return (
    <span
      aria-hidden={status.phase === "failed" ? true : undefined}
      title={status.phase === "failed" ? status.message : undefined}
      className={cn(
        "text-2xs tabular-nums",
        status.phase === "failed"
          ? "line-clamp-2 text-destructive-text"
          : "shrink-0 text-muted-foreground",
      )}
    >
      {text}
    </span>
  );
}
