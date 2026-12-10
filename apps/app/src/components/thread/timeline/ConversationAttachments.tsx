import { useEarlyLiveThumbnail } from "@/lib/useEarlyLiveThumbnail";
import { useContext, useEffect, useState, type ImgHTMLAttributes } from "react";
import { useThreadThumbnail } from "@/lib/enrolled-thumbnail-store";
import type { TimelineConversationAttachments } from "@omnyo/server-contract";
import type { PromptTextMention } from "@omnyo/domain";
import { fileNameFromPath } from "@omnyo/thread-view";
import {
  ImageLightbox,
  getWrappedImageIndex,
} from "../../ui/image-lightbox.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
} from "@omnyo/shared-ui/motion";
import {
  buildFastLightboxImageUrl,
  buildProjectAttachmentContentUrl,
  isAbsoluteLocalPath,
  isProjectAttachmentPath,
} from "@/lib/file-content-urls";
import { formatByteSize } from "@/lib/format-byte-size";
import { useAttachmentOpener } from "@/components/secondary-panel/AttachmentOpenerContext";
import type {
  ThreadTimelineLocalFileLinkHandler,
  UserAttachmentImageSrcResolver,
} from "./types.js";
import { IMAGE_ANCHOR_ATTR, pairSentImageAnchors } from "./sent-image-anchors";

import { getLocalAttachmentPreviewSrc } from "@/lib/attachment-local-previews";
import { prefetchImageUrl } from "@/lib/image-prefetch";
import {
  responsiveThumbnailSources,
  userAttachmentThumbnailSources,
} from "@/lib/user-attachment-images";
import { TimelineImagePriorityContext } from "./timeline-image-priority";

interface ConversationImageItem {
  alt: string;
  src: string;
  localPreviewSrc?: string;
  anchorLabel: string | null;
  thumbnail?: { src: string; srcSet: string };
}

export interface ConversationAttachmentItems {
  filePaths: string[];
  fileDetails: TimelineConversationAttachments["localFileDetails"];
  imageItems: ConversationImageItem[];
}

interface ConversationAttachmentsProps extends ConversationAttachmentItems {
  threadId?: string;
  align?: "start" | "end";
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler;
  projectId?: string;
}

interface BuildAttachmentItemsArgs {
  attachments: TimelineConversationAttachments | null;
  projectId?: string;
  resolveUserAttachmentImageSrc?: UserAttachmentImageSrcResolver;
  text: string;
  mentions: readonly PromptTextMention[];
}

const INTERACTIVE_ATTACHMENT_PILL_CLASS = `cursor-pointer hover:bg-state-hover ${CONTROL_PRESS_TRANSITION} ${CONTROL_PRESS_FEEDBACK}`;

function projectAttachmentHref(
  path: string,
  projectId: string | undefined,
): string | null {
  if (!projectId || !isProjectAttachmentPath({ path })) {
    return null;
  }

  return buildProjectAttachmentContentUrl(projectId, path);
}

export function buildAttachmentItems({
  attachments,
  projectId,
  resolveUserAttachmentImageSrc,
  text,
  mentions,
}: BuildAttachmentItemsArgs): ConversationAttachmentItems {
  if (!attachments) {
    return {
      filePaths: [],
      fileDetails: [],
      imageItems: [],
    };
  }

  const anchorLabels = pairSentImageAnchors({
    text,
    mentions,
    localImagePaths: attachments.localImagePaths,
  });

  const imageItems: ConversationImageItem[] = [
    ...attachments.imageUrls.map((url) => ({
      alt: fileNameFromPath(url),
      src: url,
      anchorLabel: null,
    })),
    ...attachments.localImagePaths.map((path, index) => {
      const localPreviewSrc = getLocalAttachmentPreviewSrc(path);

      const src = resolveUserAttachmentImageSrc
        ? resolveUserAttachmentImageSrc(path, projectId)
        : path;

      const thumbnail = /^(blob:|data:)/i.test(src)
        ? null
        : resolveUserAttachmentImageSrc
          ? responsiveThumbnailSources(src, (thumbnailWidth) =>
              resolveUserAttachmentImageSrc(path, projectId, {
                thumbnailWidth,
                thumbnailMode: "fast",
              }),
            )
          : userAttachmentThumbnailSources(path, projectId);

      return {
        alt: fileNameFromPath(path),
        src,
        ...(localPreviewSrc ? { localPreviewSrc } : {}),
        anchorLabel: anchorLabels[index] ?? null,
        ...(thumbnail === null ? {} : { thumbnail }),
      };
    }),
  ];

  return {
    filePaths: attachments.localFilePaths,
    fileDetails: attachments.localFileDetails,
    imageItems,
  };
}

function ConversationThumbnail({
  threadId,
  src,
  srcSet,
  ...attrs
}: ImgHTMLAttributes<HTMLImageElement> & { threadId?: string }) {
  const saved = useThreadThumbnail(threadId, src);
  const live = useEarlyLiveThumbnail(threadId, src, srcSet, attrs.sizes);
  const replica = saved ?? live?.url;

  return (
    <img
      {...attrs}
      data-enrolled-thumbnail-src={src}
      src={replica ?? (live?.kind === "pending" ? undefined : src)}
      srcSet={replica || live ? undefined : srcSet}
    />
  );
}

export function ConversationAttachments({
  threadId,
  align = "start",
  filePaths,
  fileDetails,
  imageItems,
  onOpenLocalFileLink,
  projectId,
}: ConversationAttachmentsProps) {
  const openAttachment = useAttachmentOpener();
  const imagePriority = useContext(TimelineImagePriorityContext);

  const [expandedImageIndex, setExpandedImageIndex] = useState<number | null>(
    null,
  );

  const currentImageItem =
    expandedImageIndex === null
      ? null
      : (imageItems[expandedImageIndex] ?? null);

  const hasMultipleImages = imageItems.length > 1;
  const justifyClassName = align === "end" ? "justify-end" : "justify-start";

  useEffect(() => {
    if (expandedImageIndex === null || expandedImageIndex < imageItems.length) {
      return;
    }

    setExpandedImageIndex(null);
  }, [expandedImageIndex, imageItems.length]);

  useEffect(() => {
    if (expandedImageIndex === null || imageItems.length <= 1) return;

    const prevIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction: "previous",
      itemCount: imageItems.length,
    });

    const nextIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction: "next",
      itemCount: imageItems.length,
    });

    const prevItem = imageItems[prevIndex];
    const nextItem = imageItems[nextIndex];

    if (prevItem && !prevItem.localPreviewSrc) {
      prefetchImageUrl(buildFastLightboxImageUrl(prevItem.src));
    }

    if (nextItem && !nextItem.localPreviewSrc) {
      prefetchImageUrl(buildFastLightboxImageUrl(nextItem.src));
    }
  }, [expandedImageIndex, imageItems]);

  if (filePaths.length === 0 && imageItems.length === 0) {
    return null;
  }

  return (
    <div className="mt-2 space-y-2">
      {imageItems.length > 0 ? (
        <div className={cn("flex flex-wrap gap-2", justifyClassName)}>
          {imageItems.map((imageItem, index) => (
            <ContextMenu key={`${imageItem.src}-${index}`}>
              <ContextMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "relative cursor-zoom-in overflow-hidden rounded-md border transition-[box-shadow,scale] [transition-duration:var(--motion-duration-fast),var(--motion-duration-base)] [transition-timing-function:var(--motion-ease-standard),var(--motion-ease-snappy)] active:[transition-duration:var(--motion-duration-fast)]",
                    CONTROL_PRESS_FEEDBACK,
                    "data-[image-anchor-active=true]:ring-2 data-[image-anchor-active=true]:ring-ring",
                    align === "end"
                      ? "border-surface-selected-border bg-surface-raised"
                      : "border-border bg-surface-recessed",
                  )}
                  onClick={() => setExpandedImageIndex(index)}
                  onPointerEnter={() => {
                    if (!imageItem.localPreviewSrc) {
                      prefetchImageUrl(
                        buildFastLightboxImageUrl(imageItem.src),
                      );
                    }
                  }}
                  onPointerDown={() => {
                    if (!imageItem.localPreviewSrc) {
                      prefetchImageUrl(
                        buildFastLightboxImageUrl(imageItem.src),
                      );
                    }
                  }}
                  {...(imageItem.anchorLabel
                    ? {
                        "aria-label": `${imageItem.anchorLabel}, ${imageItem.alt}`,
                        [IMAGE_ANCHOR_ATTR]: imageItem.anchorLabel,
                      }
                    : { title: imageItem.alt })}
                >
                  {imageItem.anchorLabel ? (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-1 left-1 rounded-sm bg-background/85 px-1 text-xs leading-4 font-medium text-foreground"
                    >
                      {imageItem.anchorLabel}
                    </span>
                  ) : null}
                  <ConversationThumbnail
                    threadId={threadId}
                    src={
                      imageItem.localPreviewSrc ??
                      imageItem.thumbnail?.src ??
                      imageItem.src
                    }
                    srcSet={
                      imageItem.localPreviewSrc
                        ? undefined
                        : imageItem.thumbnail?.srcSet
                    }
                    alt={imageItem.alt}
                    className={cn(
                      "object-cover",
                      align === "end" ? "h-20 w-36" : "h-16 w-24",
                    )}
                    loading={imagePriority}
                    decoding="async"
                    fetchPriority={
                      imagePriority === "eager" ? "high" : undefined
                    }
                  />
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent
                size="compact"
                aria-label={truncateMenuLabel(`${imageItem.alt} options`)}
              >
                <ContextMenuItem onSelect={() => setExpandedImageIndex(index)}>
                  <Icon name="Maximize2" aria-hidden="true" />
                  View image
                </ContextMenuItem>
                <ContextMenuItem
                  onSelect={() => {
                    void copyToClipboardWithToast("", {
                      imageUrl: imageItem.localPreviewSrc ?? imageItem.src,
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
                    void copyToClipboardWithToast(imageItem.src, {
                      successMessage: "Copied image URL",
                    });
                  }}
                >
                  <Icon name="Link" aria-hidden="true" />
                  Copy image URL
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </div>
      ) : null}
      {filePaths.length > 0 ? (
        <div className={cn("flex flex-wrap gap-1.5", justifyClassName)}>
          {filePaths.map((path) => {
            const className = cn(
              "inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-xs text-muted-foreground",
              align === "end"
                ? "border-surface-selected-border bg-surface-raised"
                : "border-border bg-surface-recessed",
            );

            const detail = fileDetails.find((file) => file.path === path);
            const fileName = detail?.name ?? fileNameFromPath(path);

            const label = (
              <span className="truncate">
                {fileName}
                {detail?.sizeBytes == null
                  ? ""
                  : ` · ${formatByteSize(detail.sizeBytes)}`}
              </span>
            );

            const attachmentHref = projectAttachmentHref(path, projectId);

            const canOpenAttachment = Boolean(
              attachmentHref && openAttachment && projectId,
            );

            const canOpenLocal = Boolean(
              !attachmentHref &&
              onOpenLocalFileLink &&
              isAbsoluteLocalPath({ path }),
            );

            const pill =
              attachmentHref && openAttachment && projectId ? (
                <button
                  type="button"
                  className={cn(className, INTERACTIVE_ATTACHMENT_PILL_CLASS)}
                  onClick={() =>
                    openAttachment({
                      name: fileName,
                      path,
                      projectId,
                    })
                  }
                >
                  {label}
                </button>
              ) : attachmentHref ? (
                <a
                  href={attachmentHref}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(className, INTERACTIVE_ATTACHMENT_PILL_CLASS)}
                >
                  {label}
                </a>
              ) : !onOpenLocalFileLink || !isAbsoluteLocalPath({ path }) ? (
                <span className={cn(className, "cursor-default")}>{label}</span>
              ) : (
                <button
                  type="button"
                  className={cn(className, INTERACTIVE_ATTACHMENT_PILL_CLASS)}
                  onClick={() => {
                    onOpenLocalFileLink({
                      lineRange: null,
                      openTargetId: null,
                      path,
                    });
                  }}
                >
                  {label}
                </button>
              );

            return (
              <ContextMenu key={path}>
                <ContextMenuTrigger asChild>{pill}</ContextMenuTrigger>
                <ContextMenuContent
                  size="default"
                  aria-label={truncateMenuLabel(`${fileName} options`)}
                >
                  {canOpenAttachment && openAttachment && projectId ? (
                    <ContextMenuItem
                      onSelect={() =>
                        openAttachment({
                          name: fileName,
                          path,
                          projectId,
                        })
                      }
                    >
                      <Icon name="ArrowUpRight" aria-hidden="true" />
                      Open
                    </ContextMenuItem>
                  ) : null}
                  {canOpenLocal && onOpenLocalFileLink ? (
                    <ContextMenuItem
                      onSelect={() =>
                        onOpenLocalFileLink({
                          lineRange: null,
                          openTargetId: null,
                          path,
                        })
                      }
                    >
                      <Icon name="ArrowUpRight" aria-hidden="true" />
                      Open
                    </ContextMenuItem>
                  ) : null}
                  {attachmentHref ? (
                    <ContextMenuItem
                      onSelect={() => {
                        window.open(
                          attachmentHref,
                          "_blank",
                          "noopener,noreferrer",
                        );
                      }}
                    >
                      <Icon name="ExternalLink" aria-hidden="true" />
                      Open in new tab
                    </ContextMenuItem>
                  ) : null}
                  <ContextMenuItem
                    onSelect={() => {
                      void copyToClipboardWithToast(path, {
                        successMessage: "Copied path",
                      });
                    }}
                  >
                    <Icon name="Copy" aria-hidden="true" />
                    Copy path
                  </ContextMenuItem>
                  <ContextMenuItem
                    onSelect={() => {
                      void copyToClipboardWithToast(fileName, {
                        successMessage: "Copied filename",
                      });
                    }}
                  >
                    <Icon name="File" aria-hidden="true" />
                    Copy filename
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
        </div>
      ) : null}
      <ImageLightbox
        title="Attached image preview"
        imageSrc={
          currentImageItem
            ? (currentImageItem.localPreviewSrc ??
              buildFastLightboxImageUrl(currentImageItem.src))
            : null
        }
        fullResolutionSrc={
          currentImageItem?.localPreviewSrc
            ? null
            : (currentImageItem?.src ?? null)
        }
        placeholderSrc={
          currentImageItem?.localPreviewSrc
            ? null
            : (currentImageItem?.thumbnail?.src ?? null)
        }
        imageAlt={currentImageItem?.alt ?? "Attached image"}
        hasMultipleImages={hasMultipleImages}
        onPrevious={() => {
          setExpandedImageIndex(
            expandedImageIndex === null || imageItems.length <= 1
              ? expandedImageIndex
              : getWrappedImageIndex({
                  currentIndex: expandedImageIndex,
                  direction: "previous",
                  itemCount: imageItems.length,
                }),
          );
        }}
        onNext={() => {
          setExpandedImageIndex(
            expandedImageIndex === null || imageItems.length <= 1
              ? expandedImageIndex
              : getWrappedImageIndex({
                  currentIndex: expandedImageIndex,
                  direction: "next",
                  itemCount: imageItems.length,
                }),
          );
        }}
        onClose={() => setExpandedImageIndex(null)}
      />
    </div>
  );
}
