import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { AttachmentImageMenu } from "../AttachmentImageMenu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@omnyo/shared-ui/hover-card";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { PROMPT_MENTION_PILL_CLASS } from "@/components/promptbox/mentions/prompt-mention-display";
import { promptMentionClipboardDataAttributes } from "@/components/promptbox/mentions/prompt-mention-clipboard";
import { promptImageAnchorText } from "@omnyo/client-core";
import { usePromptImageAnchors } from "../attachment-anchor-focus";
import {
  beginImageMove,
  endImageMove,
  type PromptImageAnchorRef,
} from "./prompt-image-anchor";

const UNCLEAR_LABEL = "Image link unclear. Remove it and add the image again.";

type PreviewMode = "closed" | "hover" | "pinned";

interface PreviewOwner {
  close: () => void;
}

let openPreviewOwner: PreviewOwner | null = null;

function claimOpenPreview(owner: PreviewOwner) {
  if (openPreviewOwner !== owner) openPreviewOwner?.close();
  openPreviewOwner = owner;
}

function releaseOpenPreview(owner: PreviewOwner) {
  if (openPreviewOwner === owner) openPreviewOwner = null;
}

function useAnchorPreview() {
  const [mode, setMode] = useState<PreviewMode>("closed");
  const timerRef = useRef<number | undefined>(undefined);

  const [owner] = useState<PreviewOwner>(() => ({
    close: () => {
      window.clearTimeout(timerRef.current);
      setMode("closed");
    },
  }));

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      releaseOpenPreview(owner);
    },
    [owner],
  );

  const schedule = (action: () => void, delayMs: number) => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(action, delayMs);
  };

  const show = (next: Exclude<PreviewMode, "closed">) => {
    window.clearTimeout(timerRef.current);
    claimOpenPreview(owner);
    setMode(next);
  };

  const hide = () => {
    window.clearTimeout(timerRef.current);
    releaseOpenPreview(owner);
    setMode("closed");
  };

  return {
    open: mode !== "closed",
    passive: mode === "hover",
    hide,
    toggle: () => (mode === "pinned" ? hide() : show("pinned")),
    enterChip: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch") return;

      if (mode !== "closed") {
        window.clearTimeout(timerRef.current);

        return;
      }

      if (event.buttons !== 0) return;
      schedule(() => show("hover"), HOVER_DELAY_MS.preview);
    },
    enterPreview: () => {
      if (mode === "hover") window.clearTimeout(timerRef.current);
    },
    leave: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch" || mode === "pinned") return;

      if (mode === "hover") schedule(hide, HOVER_DELAY_MS.close);
      else window.clearTimeout(timerRef.current);
    },
  };
}

export function PromptImageAnchorPill({
  anchor,
  isSelected,
  view,
  getPos,
}: Partial<Pick<NodeViewProps, "view" | "getPos">> & {
  anchor: PromptImageAnchorRef;
  isSelected: boolean;
}) {
  const anchors = usePromptImageAnchors();
  const preview = useAnchorPreview();
  const chipRef = useRef<HTMLSpanElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const restoreEditorFocus = useRef(false);
  const state = anchors?.resolve(anchor) ?? { status: "missing" as const };
  const boundKey = state.status === "bound" ? state.key : null;
  const upload = state.status === "pending" ? state.upload : undefined;
  const setActiveKey = anchors?.setActiveKey;

  useEffect(() => {
    if (!isSelected || boundKey === null || !setActiveKey) return;
    setActiveKey(boundKey);

    return () => setActiveKey(null);
  }, [boundKey, isSelected, setActiveKey]);

  const isActive = boundKey !== null && anchors?.activeKey === boundKey;
  const isUnclear = state.status === "ambiguous" || state.status === "missing";

  const ariaLabel =
    state.status === "bound"
      ? `Image ${anchor.label.slice(3)}, ${state.attachment.name}`
      : state.status === "pending"
        ? `Image ${anchor.label.slice(3)}, uploading`
        : `Image ${anchor.label.slice(3)}. ${UNCLEAR_LABEL}`;

  const previewControls =
    state.status === "bound"
      ? {
          ref: chipRef,
          role: "button",
          tabIndex: 0,
          "aria-expanded": preview.open,
          onClick: (event: MouseEvent<HTMLElement>) => {
            if (
              event.button !== 0 ||
              event.detail > 1 ||
              event.metaKey ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey
            ) {
              return;
            }

            if (event.detail && restoreEditorFocus.current) view?.focus();
            preview.toggle();
          },
          onMouseDown: (event: MouseEvent<HTMLElement>) => {
            if (event.button === 0)
              restoreEditorFocus.current = view?.hasFocus() ?? false;
          },
          draggable: Boolean(view && getPos),
          onDragStart: (event: DragEvent<HTMLElement>) => {
            if (!view?.editable || !getPos) {
              event.preventDefault();

              return;
            }

            event.stopPropagation();
            preview.hide();
            setActiveKey?.(null);
            beginImageMove(view, getPos, event.dataTransfer);
          },
          onDragEnd: () => {
            if (view) endImageMove(view);
          },
          onContextMenu: preview.hide,
          onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            preview.toggle();
          },
          onBlur: (event: FocusEvent<HTMLElement>) => {
            const next = event.relatedTarget;

            if (
              next instanceof Node &&
              (chipRef.current?.contains(next) ||
                previewRef.current?.contains(next))
            ) {
              return;
            }

            preview.hide();
          },
        }
      : { role: "img" };

  const chip = (
    <span
      className={cn(
        PROMPT_MENTION_PILL_CLASS,
        "selection:bg-transparent [&_*]:selection:bg-transparent",
        isSelected && "prompt-mention-pill--selected",
        isActive && "ring-2 ring-ring",
        state.status === "bound" &&
          "cursor-grab select-none active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        !isUnclear &&
          (anchors?.onRemove || upload?.cancel) &&
          "pr-5 max-md:pointer-coarse:pr-7",
        isUnclear &&
          "border-attention/50 bg-surface-attention text-warning-text",
      )}
      {...promptMentionClipboardDataAttributes({
        resource: {
          kind: "attachment",
          path: anchor.path,
          label: anchor.label,
        },
        serializedText: promptImageAnchorText(anchor.label),
      })}
      data-image-anchor={anchor.label}
      aria-label={ariaLabel}
      {...previewControls}
      onPointerEnter={(event: PointerEvent<HTMLElement>) => {
        if (boundKey === null) return;
        setActiveKey?.(boundKey);
        preview.enterChip(event);
      }}
      onPointerLeave={(event: PointerEvent<HTMLElement>) => {
        if (boundKey === null) return;
        setActiveKey?.(null);
        preview.leave(event);
      }}
    >
      {state.status === "bound" ? (
        <img
          src={state.previewSrc}
          alt=""
          decoding="async"
          className="-ml-0.5 size-4 shrink-0 self-center rounded-sm object-cover"
          draggable={false}
        />
      ) : state.status === "pending" && state.previewSrc ? (
        <img
          src={state.previewSrc}
          alt=""
          decoding="async"
          className="-ml-0.5 size-4 shrink-0 self-center rounded-sm object-cover opacity-70"
          draggable={false}
        />
      ) : (
        <Icon
          name={isUnclear ? "AlertCircle" : "Loading"}
          className={cn(
            "-ml-0.5 size-4 shrink-0 self-center",
            !isUnclear && "animate-spin",
          )}
          aria-hidden
        />
      )}
      <span className="truncate">{anchor.label}</span>
    </span>
  );

  const wrapper = (remove?: () => void) => (
    <NodeViewWrapper
      as="span"
      className="relative mx-1 inline-flex max-w-full items-center"
    >
      {state.status === "bound" ? (
        <HoverCardTrigger asChild>{chip}</HoverCardTrigger>
      ) : (
        chip
      )}
      {remove ? (
        <button
          type="button"
          aria-label={
            upload
              ? `Cancel upload of ${upload.file.name}`
              : `Remove ${anchor.label}`
          }
          className="absolute right-0.5 inline-flex size-4 max-md:pointer-coarse:right-0 max-md:pointer-coarse:size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            preview.hide();
            remove();
          }}
        >
          <Icon name="X" className="size-3" />
        </button>
      ) : null}
    </NodeViewWrapper>
  );

  if (state.status !== "bound") return wrapper(upload?.cancel);

  const image = (
    <img
      src={state.previewSrc}
      alt={state.attachment.name}
      decoding="async"
      className="block max-h-[min(24rem,calc(var(--radix-hover-card-content-available-height)_-_0.5rem))] max-w-[min(32rem,calc(var(--radix-hover-card-content-available-width)_-_0.5rem))] rounded-lg object-contain"
    />
  );

  const viewImage = anchors?.onView;

  return (
    <HoverCard open={preview.open}>
      {viewImage ? (
        <AttachmentImageMenu
          inline
          attachment={state.attachment}
          imageSrc={state.previewSrc}
          onView={() => viewImage(state.attachment)}
          onRemove={anchors?.onRemove}
        >
          {wrapper}
        </AttachmentImageMenu>
      ) : (
        wrapper()
      )}
      <HoverCardContent
        ref={previewRef}
        data-omnyo-native-occlusion={preview.passive ? "passive" : undefined}
        inert={!preview.open}
        side="top"
        className="w-auto overflow-hidden p-1"
        onPointerEnter={preview.enterPreview}
        onPointerLeave={preview.leave}
        onEscapeKeyDown={(event) => {
          if (!preview.open) return;
          event.preventDefault();
          event.stopPropagation();
          preview.hide();
        }}
        onPointerDownOutside={(event) => {
          if (
            event.target instanceof Node &&
            chipRef.current?.contains(event.target)
          ) {
            event.preventDefault();

            return;
          }

          preview.hide();
        }}
      >
        {viewImage ? (
          <button
            type="button"
            aria-label="View image"
            className="block cursor-zoom-in"
            onClick={() => {
              preview.hide();
              viewImage(state.attachment);
            }}
          >
            {image}
          </button>
        ) : (
          image
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
