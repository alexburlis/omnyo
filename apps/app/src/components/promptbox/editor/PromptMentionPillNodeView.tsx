import { useContext, type KeyboardEvent, type MouseEvent } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import {
  PROMPT_MENTION_PILL_CLASS,
  promptMentionPillClassName,
  promptMentionPillParts,
  promptMentionPillVariant,
  promptMentionTooltipLabel,
} from "@/components/promptbox/mentions/prompt-mention-display";
import { PromptMentionIcon } from "@/components/promptbox/mentions/PromptMentionIcon";
import { promptMentionClipboardDataAttributes } from "@/components/promptbox/mentions/prompt-mention-clipboard";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { PromptMentionLinkContext } from "./prompt-mention-link";
import { parsePromptEditorMentionAttrs } from "./prompt-editor-serialization";
import { useThreadTitleDisplayText } from "@/components/thread/ThreadTitleMentions";
import { promptImageAnchorFromAttrs } from "./prompt-image-anchor";
import { PromptImageAnchorPill } from "./PromptImageAnchorPill";

const EDITOR_MENTION_PILL_CLASS = cn(
  "group",
  PROMPT_MENTION_PILL_CLASS,
  "selection:bg-transparent [&_*]:selection:bg-transparent",
);

export function PromptMentionPillNodeView({
  node,
  view,
  getPos,
  decorations,
}: NodeViewProps) {
  const resolveLink = useContext(PromptMentionLinkContext);
  const attrs = parsePromptEditorMentionAttrs(node.attrs);

  const threadDisplayLabel = useThreadTitleDisplayText(
    attrs?.resource.kind === "thread" ? attrs.resource.label : "",
  );

  const fallbackSerializedText =
    typeof node.attrs.serializedText === "string"
      ? node.attrs.serializedText
      : undefined;

  const isSelected = decorations.some(
    (decoration) => decoration.spec?.mentionSelected === true,
  );

  const selectedClass = isSelected ? "prompt-mention-pill--selected" : null;
  const imageAnchor = promptImageAnchorFromAttrs(node.attrs);

  if (imageAnchor) {
    return (
      <PromptImageAnchorPill
        anchor={imageAnchor}
        isSelected={isSelected}
        view={view}
        getPos={getPos}
      />
    );
  }

  if (!attrs) {
    return (
      <NodeViewWrapper
        as="span"
        className={cn(EDITOR_MENTION_PILL_CLASS, selectedClass)}
        data-prompt-mention="true"
      >
        {fallbackSerializedText ?? "@mention"}
      </NodeViewWrapper>
    );
  }

  const resource =
    attrs.resource.kind === "thread"
      ? { ...attrs.resource, label: threadDisplayLabel }
      : attrs.resource;

  const activate = resolveLink?.(resource) ?? null;
  const title = promptMentionTooltipLabel(resource);
  const activationLabel = activate ? `Open ${title}` : undefined;

  const handleClick = activate
    ? (event: MouseEvent<HTMLElement>) => {
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey
        ) {
          return;
        }

        const selection = window.getSelection();

        if (selection && !selection.isCollapsed) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        activate();
      }
    : undefined;

  const handleKeyDown = activate
    ? (event: KeyboardEvent<HTMLElement>) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }

        event.preventDefault();
        event.stopPropagation();
        activate();
      }
    : undefined;

  const variant = promptMentionPillVariant(resource);
  const parts = promptMentionPillParts(resource);

  return (
    <NodeViewWrapper
      as="span"
      className={promptMentionPillClassName(
        resource,
        "group selection:bg-transparent [&_*]:selection:bg-transparent",
        selectedClass,
        activate && "cursor-pointer",
      )}
      {...promptMentionClipboardDataAttributes(attrs)}
      data-prompt-mention-kind={variant}
      role={activate ? "button" : undefined}
      tabIndex={activate ? 0 : undefined}
      aria-label={activationLabel}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <PromptMentionIcon
        resource={resource}
        className={cn(
          "-ml-px shrink-0 self-center",
          variant === "default" ? "size-4" : "size-3.5",
        )}
      />
      {parts.trigger !== null ? (
        <span className="prompt-mention-pill__trigger">{parts.trigger}</span>
      ) : null}
      <span
        className={cn(
          "prompt-mention-pill__label truncate",
          activate && "group-hover:underline",
        )}
        title={title}
      >
        {parts.label}
      </span>
      {parts.kindTag !== null ? (
        <span className="prompt-mention-pill__kind" aria-hidden="true">
          {parts.kindTag}
        </span>
      ) : null}
    </NodeViewWrapper>
  );
}
