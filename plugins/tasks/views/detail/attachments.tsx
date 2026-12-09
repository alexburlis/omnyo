import { useEffect, useState } from "react";
import { experimental_copyToClipboard } from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { attachmentDownloadUrl } from "../../shared/attachments.js";
import type { Attachment } from "../../shared/contract.js";
import { errorMessage } from "../../shared/errors.js";
import { formatFileSize } from "../activity/time.js";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import { Icon } from "@/components/ui/icon";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import {
  CONTROL_HOVER_TRANSITION,
  MOTION_DURATION_MS,
  TRANSITION_FALLBACK_SLACK_MS,
} from "@/components/ui/motion";
import { cn } from "@/lib/utils";

let tokenPromise: Promise<string> | null = null;

function pluginToken(): Promise<string> {
  tokenPromise ??= (async () => {
    const response = await fetch("/api/v1/plugins/tasks/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    const json: unknown = await response.json().catch(() => null);

    const token =
      json && typeof json === "object" && "token" in json
        ? (json as { token: unknown }).token
        : undefined;

    if (!response.ok || typeof token !== "string") {
      throw new Error(`failed to fetch plugin token (HTTP ${response.status})`);
    }

    return token;
  })();
  tokenPromise.catch(() => {
    tokenPromise = null;
  });

  return tokenPromise;
}

export type AttachmentOwnerRef = { taskId: string } | { commentId: string };

export async function uploadAttachment(
  file: File,
  owner: AttachmentOwnerRef,
): Promise<{ attachmentId: string; url: string }> {
  const token = await pluginToken();

  const query = new URLSearchParams({
    ...owner,
    fileName: file.name || "attachment",
    mime: file.type || "application/octet-stream",
  });

  const response = await fetch(
    `/api/v1/plugins/tasks/http/attachments/upload?${query.toString()}`,
    {
      method: "POST",
      headers: { "x-omnyo-plugin-token": token },
      body: file,
    },
  );

  const json: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      json && typeof json === "object" && "error" in json
        ? String((json as { error: unknown }).error)
        : `upload failed (HTTP ${response.status})`;

    throw new Error(message);
  }

  const result = json as { attachmentId: string; url: string };

  return { attachmentId: result.attachmentId, url: result.url };
}

export function Lightbox({
  attachment,
  onClose,
}: {
  attachment: Attachment | null;
  onClose: () => void;
}) {
  const [shown, setShown] = useState(attachment);
  const open = attachment !== null;

  if (attachment !== null && attachment !== shown) setShown(attachment);

  useEffect(() => {
    if (open) return;

    const timer = window.setTimeout(
      () => setShown(null),
      MOTION_DURATION_MS.fast + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };

    window.addEventListener("keydown", onKeyDown, true);

    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (shown === null) return null;

  return (
    <div
      role="dialog"
      aria-modal={open ? true : undefined}
      aria-hidden={open ? undefined : true}
      aria-label={shown.fileName}
      className={cn(
        "fixed inset-0 z-50 flex items-center justify-center p-8",
        !open &&
          "pointer-events-none animate-out fade-out-0 fill-mode-forwards",
      )}
      onClick={onClose}
    >
      <span
        aria-hidden
        className="absolute inset-0 animate-in fade-in-0"
        style={{
          background: "color-mix(in oklab, var(--ink) 60%, transparent)",
        }}
      />
      <img
        src={attachmentDownloadUrl(shown.id)}
        alt={shown.fileName}
        className="relative max-h-full max-w-full animate-in rounded-md shadow-md fade-in-0 zoom-in-97"
        onClick={(event) => event.stopPropagation()}
      />
      <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 animate-in items-center gap-2 rounded-md bg-popover/90 px-3 py-1.5 text-xs text-popover-foreground shadow-md fade-in-0">
        <span className="max-w-72 truncate">{shown.fileName}</span>
        <span className="text-muted-foreground">
          {formatFileSize(shown.sizeBytes)}
        </span>
      </div>
      <button
        type="button"
        aria-label="Close"
        className={cn(
          "absolute right-3 top-3 flex size-8 animate-in items-center justify-center rounded-md bg-popover/90 text-popover-foreground shadow-md fade-in-0 hover:bg-popover",
          CONTROL_HOVER_TRANSITION,
        )}
        onClick={onClose}
      >
        <Icon name="X" className="size-4" />
      </button>
    </div>
  );
}

export function AttachmentsGrid({
  attachments,
  onRemove,
  onError,
  canRemove = true,
}: {
  attachments: Attachment[];
  canRemove?: boolean;
  onRemove: (attachment: Attachment) => void | Promise<void>;
  onError: (message: string) => void;
}) {
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const [confirm, setConfirm] = useState<Attachment | null>(null);

  const requestRemove = (attachment: Attachment) => setConfirm(attachment);

  const performRemove = (attachment: Attachment) => {
    if (!canRemove) return;
    setConfirm(null);
    setLightbox((current) => (current?.id === attachment.id ? null : current));
    void Promise.resolve(onRemove(attachment)).catch((error: unknown) => {
      onError(errorMessage(error));
    });
  };

  if (attachments.length === 0) return null;

  const files = attachments.filter((attachment) => !attachment.isImage);
  const images = attachments.filter((attachment) => attachment.isImage);

  const removeButton = (attachment: Attachment, variant: "image" | "file") => {
    if (!canRemove) return null;

    const base =
      variant === "image"
        ? `absolute right-1 top-1 z-10 rounded-full bg-black/55 p-0.5 text-white hover:bg-black/70 ${CONTROL_HOVER_TRANSITION}`
        : `shrink-0 rounded p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground ${CONTROL_HOVER_TRANSITION}`;

    return (
      <button
        type="button"
        aria-label={`Remove ${attachment.fileName}`}
        className={base}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          requestRemove(attachment);
        }}
      >
        <Icon name="X" className="size-3" />
      </button>
    );
  };

  const fileCard = (attachment: Attachment) => (
    <ResourceContextMenu
      key={attachment.id}
      label={attachment.fileName}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      items={[
        {
          label: "Copy file name",
          icon: "Copy",
          onSelect: () => {
            void experimental_copyToClipboard({
              text: attachment.fileName,
            }).then((ok) => {
              if (ok) toast.success("Copied file name");
            });
          },
        },
        ...(canRemove
          ? [
              { kind: "separator" as const },
              {
                label: "Remove attachment",
                icon: "Trash2" as const,
                tone: "destructive" as const,
                onSelect: () => requestRemove(attachment),
              },
            ]
          : []),
      ]}
    >
      <div className="flex items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm shadow-2xs">
        <a
          href={attachmentDownloadUrl(attachment.id)}
          download={attachment.fileName}
          className="flex min-w-0 items-center gap-2 rounded-sm hover:bg-state-hover"
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
            <Icon name="File" className="size-3.5" />
          </span>
          <span className="min-w-0">
            <span className="block max-w-48 truncate">{attachment.fileName}</span>
            <span className="block text-2xs text-muted-foreground">
              {formatFileSize(attachment.sizeBytes)}
            </span>
          </span>
        </a>
        {removeButton(attachment, "file")}
      </div>
    </ResourceContextMenu>
  );

  const imageTile = (attachment: Attachment) => {
    const items: ResourceOverflowMenuItem[] = [
      {
        label: "Preview image",
        icon: "Eye",
        onSelect: () => setLightbox(attachment),
      },
      {
        label: "Copy file name",
        icon: "Copy",
        onSelect: () => {
          void experimental_copyToClipboard({ text: attachment.fileName }).then(
            (ok) => {
              if (ok) toast.success("Copied file name");
            },
          );
        },
      },
      ...(canRemove
        ? [
            { kind: "separator" as const },
            {
              label: "Remove attachment",
              icon: "Trash2" as const,
              tone: "destructive" as const,
              onSelect: () => requestRemove(attachment),
            },
          ]
        : []),
    ];

    return (
      <ResourceContextMenu
        key={attachment.id}
        label={attachment.fileName}
        items={items}
      >
        <div className="group relative overflow-hidden rounded-md border border-border shadow-2xs">
          <button
            type="button"
            className="block"
            title={`${attachment.fileName} · ${formatFileSize(attachment.sizeBytes)}`}
            onClick={() => setLightbox(attachment)}
          >
            <img
              src={attachmentDownloadUrl(attachment.id)}
              alt={attachment.fileName}
              className="block h-24 w-36 object-cover transition-opacity group-hover:opacity-90"
            />
            <span
              className="absolute inset-x-0 bottom-0 truncate px-1.5 py-0.5 text-left text-2xs opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
              style={{
                background: "color-mix(in oklab, var(--ink) 55%, transparent)",
                color: "var(--canvas)",
              }}
            >
              {attachment.fileName}
            </span>
          </button>
          {removeButton(attachment, "image")}
        </div>
      </ResourceContextMenu>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      {files.length > 0 ? (
        <div className="flex flex-wrap items-start gap-2">
          {files.map(fileCard)}
        </div>
      ) : null}
      {images.length > 0 ? (
        <div className="flex flex-wrap items-start gap-2">
          {images.map(imageTile)}
        </div>
      ) : null}
      <Lightbox attachment={lightbox} onClose={() => setLightbox(null)} />
      <ConfirmDeleteDialog
        className="max-w-sm"
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        {confirm ? (
          <ConfirmDeleteDialogContent
            title="Remove attachment?"
            description={`"${confirm.fileName}" will be permanently removed. Any references in the task description will be removed too. This cannot be undone.`}
            confirmLabel="Remove"
            pending={false}
            size="sm"
            onCancel={() => setConfirm(null)}
            onConfirm={() => {
              setConfirm(null);
              void performRemove(confirm);
            }}
          />
        ) : null}
      </ConfirmDeleteDialog>
    </div>
  );
}
