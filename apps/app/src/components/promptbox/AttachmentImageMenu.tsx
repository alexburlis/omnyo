import type { ReactNode } from "react";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { releaseLocalAttachmentPreview } from "@/lib/attachment-local-previews";

export function AttachmentImageMenu({
  attachment,
  inline = false,
  imageSrc,
  onView,
  onRemove,
  children,
}: {
  attachment: PromptDraftAttachment;
  imageSrc: string;
  inline?: boolean;
  onView: () => void;
  onRemove?: (attachment: PromptDraftAttachment) => void;
  children: (remove: (() => void) | undefined) => ReactNode;
}) {
  const remove = onRemove
    ? () => {
        releaseLocalAttachmentPreview(attachment.path);
        onRemove(attachment);
      }
    : undefined;

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={
          inline
            ? undefined
            : (event) =>
                isContainerContextMenuTarget(
                  event.target,
                  "button[aria-label^='Remove']",
                )
        }
      >
        {children(remove)}
      </ContextMenuTrigger>
      <ContextMenuContent
        size="compact"
        aria-label={truncateMenuLabel(`${attachment.name} options`)}
      >
        <ContextMenuItem onSelect={onView}>
          <Icon name="Maximize2" aria-hidden="true" />
          View image
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast("", {
              imageUrl: imageSrc,
              successMessage: "Copied image",
              errorMessage: "Failed to copy image",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy image
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(attachment.path, {
              successMessage: "Copied path",
            });
          }}
        >
          <Icon name="Copy" aria-hidden="true" />
          Copy path
        </ContextMenuItem>
        {onRemove ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={remove}>
              <Icon name="Trash2" aria-hidden="true" />
              Remove
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
