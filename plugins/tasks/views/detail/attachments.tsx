import { useId, useRef, useState, type RefObject } from "react";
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
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import { CONTROL_HOVER_TRANSITION } from "@/components/ui/motion";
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
  opener,
  onClose,
}: {
  attachment: Attachment | null;
  opener?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={attachment !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        hideCloseButton
        aria-describedby={undefined}
        onAfterCloseAutoFocus={() => opener?.current?.focus()}
        className="w-max max-w-[calc(100dvw-2rem)] justify-items-center gap-2 bg-transparent p-2 shadow-none"
      >
        {attachment ? (
          <>
            <DialogTitle className="sr-only">{attachment.fileName}</DialogTitle>
            <img
              src={attachmentDownloadUrl(attachment.id)}
              alt={attachment.fileName}
              className="max-h-[72dvh] w-auto max-w-full rounded-md object-contain shadow-md"
            />
            <div className="flex max-w-full items-center gap-2 rounded-md bg-popover/90 px-3 py-1.5 text-xs text-popover-foreground shadow-md">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {attachment.fileName}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {formatFileSize(attachment.sizeBytes)}
              </span>
            </div>
            <DialogClose
              aria-label="Close"
              className={cn(
                "absolute right-3 top-3 flex size-8 items-center justify-center rounded-md bg-popover/90 text-popover-foreground shadow-md hover:bg-popover",
                CONTROL_HOVER_TRANSITION,
              )}
            >
              <Icon name="X" className="size-4" />
            </DialogClose>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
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
  const attachmentIdPrefix = useId();
  const lightboxOpener = useRef<HTMLElement | null>(null);

  const openLightbox = (attachment: Attachment) => {
    lightboxOpener.current = document.getElementById(
      `${attachmentIdPrefix}-${attachment.id}`,
    );
    setLightbox(attachment);
  };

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
            <span className="block max-w-48 truncate">
              {attachment.fileName}
            </span>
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
        onSelect: () => openLightbox(attachment),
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
            id={`${attachmentIdPrefix}-${attachment.id}`}
            className="block"
            title={`${attachment.fileName} · ${formatFileSize(attachment.sizeBytes)}`}
            onClick={() => openLightbox(attachment)}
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
      <Lightbox
        attachment={lightbox}
        opener={lightboxOpener}
        onClose={() => setLightbox(null)}
      />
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
