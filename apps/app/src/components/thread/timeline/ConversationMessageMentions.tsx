import type { KeyboardEvent, MouseEvent } from "react";
import { Link } from "react-router-dom";
import type { PromptMentionResource, PromptTextMention } from "@omnyo/domain";
import { RouteAnchor } from "@/components/ui/app-route-anchor.js";
import { getProjectComposeRoutePath } from "@/lib/route-paths";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  PROMPT_MENTION_PILL_CLASS,
  promptMentionPillClassName,
  promptMentionPillParts,
  promptMentionPillVariant,
  promptMentionTooltipLabel,
} from "@/components/promptbox/mentions/prompt-mention-display";
import { PromptMentionIcon } from "@/components/promptbox/mentions/PromptMentionIcon";
import { promptMentionClipboardDataAttributes } from "@/components/promptbox/mentions/prompt-mention-clipboard";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import { useThreadRoutePath } from "@/components/thread/thread-title-mention-context";

interface PromptMentionPillProps {
  interactive?: boolean;
  resource: PromptMentionResource;
  resolveMentionLink?: PromptMentionLinkResolver;
  serializedText: string;
  onActivate?: () => void;
}

interface ShiftMentionsToTextRangeArgs {
  mentions: readonly PromptTextMention[];
  rangeEnd: number;
  rangeStart: number;
}

interface ClipMentionTextToVisibleRangeArgs {
  mentions: readonly PromptTextMention[];
  rangeStart: number;
  text: string;
}

interface ClipMentionTextToVisibleRangeResult {
  mentions: PromptTextMention[];
  text: string;
}

export function shiftMentionsToTextRange({
  mentions,
  rangeEnd,
  rangeStart,
}: ShiftMentionsToTextRangeArgs): PromptTextMention[] {
  return mentions.flatMap((mention) => {
    if (mention.start < rangeStart || mention.end > rangeEnd) {
      return [];
    }

    return [
      {
        ...mention,
        start: mention.start - rangeStart,
        end: mention.end - rangeStart,
      },
    ];
  });
}

export function clipMentionTextToVisibleRange({
  mentions,
  rangeStart,
  text,
}: ClipMentionTextToVisibleRangeArgs): ClipMentionTextToVisibleRangeResult {
  const rangeEnd = rangeStart + text.length;

  const clippedRangeEnd = mentions.reduce<number>((currentEnd, mention) => {
    const crossesVisibleEnd =
      mention.start >= rangeStart &&
      mention.start < currentEnd &&
      mention.end > currentEnd;

    return crossesVisibleEnd ? mention.start : currentEnd;
  }, rangeEnd);

  return {
    text: text.slice(0, clippedRangeEnd - rangeStart),
    mentions: shiftMentionsToTextRange({
      mentions,
      rangeStart,
      rangeEnd: clippedRangeEnd,
    }),
  };
}

function mentionPillClassName(
  interactive: boolean,
  resource?: PromptMentionResource,
): string {
  const variant = resource ? promptMentionPillVariant(resource) : "default";

  const sharedExtras = [
    variant === "default" && "font-normal",
    "no-underline hover:no-underline",
    interactive ? "cursor-pointer hover:bg-state-hover" : "cursor-default",
  ];

  return resource
    ? promptMentionPillClassName(resource, ...sharedExtras)
    : cn(PROMPT_MENTION_PILL_CLASS, ...sharedExtras);
}

interface MessageMentionPillProps {
  interactive?: boolean;
  messageSeq: number;
  resource: PromptMentionResource;
  threadId: string;
}

export function MessageMentionPill({
  interactive = true,
  messageSeq,
  resource,
  threadId,
}: MessageMentionPillProps) {
  const threadRoutePath = useThreadRoutePath();
  const projectId = resource.kind === "thread" ? resource.projectId : undefined;
  const title = `${promptMentionTooltipLabel(resource)} · message`;

  const labelNode = (
    <>
      <PromptMentionIcon
        resource={resource}
        className="size-3.5 shrink-0 self-center text-muted-foreground"
      />
      <span className="truncate">{resource.label}</span>
      <span className="shrink-0 text-muted-foreground">· message</span>
    </>
  );

  if (!interactive) {
    return (
      <span className={mentionPillClassName(false, resource)} title={title}>
        {labelNode}
      </span>
    );
  }

  return (
    <RouteAnchor
      className={mentionPillClassName(true, resource)}
      href={threadRoutePath(threadId, projectId, messageSeq)}
      title={title}
    >
      {labelNode}
    </RouteAnchor>
  );
}

export function PromptMentionPill({
  interactive = true,
  resource,
  resolveMentionLink,
  serializedText,
  onActivate,
}: PromptMentionPillProps) {
  const threadRoutePath = useThreadRoutePath();
  const title = promptMentionTooltipLabel(resource);
  const variant = promptMentionPillVariant(resource);
  const parts = promptMentionPillParts(resource);

  const clipboardAttributes = promptMentionClipboardDataAttributes({
    resource,
    serializedText,
  });

  const iconClassName = cn(
    "size-3.5 shrink-0 self-center",
    variant === "default" && "text-muted-foreground",
  );

  const labelNode = (
    <>
      <PromptMentionIcon resource={resource} className={iconClassName} />
      {parts.trigger !== null ? (
        <span className="prompt-mention-pill__trigger">{parts.trigger}</span>
      ) : null}
      <span className="prompt-mention-pill__label truncate">{parts.label}</span>
      {parts.kindTag !== null ? (
        <span className="prompt-mention-pill__kind" aria-hidden="true">
          {parts.kindTag}
        </span>
      ) : null}
    </>
  );

  if (!interactive) {
    return (
      <span
        className={mentionPillClassName(false, resource)}
        {...clipboardAttributes}
        data-prompt-mention-kind={variant}
        title={title}
      >
        {labelNode}
      </span>
    );
  }

  if (onActivate) {
    return (
      <span
        role="link"
        tabIndex={0}
        className={mentionPillClassName(true, resource)}
        {...clipboardAttributes}
        data-prompt-mention-kind={variant}
        onClick={(event: MouseEvent<HTMLSpanElement>) => {
          event.stopPropagation();
          onActivate();
        }}
        onKeyDown={(event: KeyboardEvent<HTMLSpanElement>) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onActivate();
          }
        }}
        title={title}
      >
        {labelNode}
      </span>
    );
  }

  if (resource.kind === "thread") {
    return (
      <RouteAnchor
        className={mentionPillClassName(true, resource)}
        {...clipboardAttributes}
        data-prompt-mention-kind={variant}
        href={threadRoutePath(resource.threadId, resource.projectId, null)}
        title={title}
      >
        {labelNode}
      </RouteAnchor>
    );
  }

  if (resource.kind === "project") {
    return (
      <Link
        className={mentionPillClassName(true, resource)}
        {...clipboardAttributes}
        data-prompt-mention-kind={variant}
        to={getProjectComposeRoutePath(resource.projectId)}
        title={title}
      >
        {labelNode}
      </Link>
    );
  }

  if (resource.kind === "path" || resource.kind === "attachment") {
    const activate = resolveMentionLink?.(resource) ?? null;

    if (activate) {
      return (
        <button
          type="button"
          className={mentionPillClassName(true, resource)}
          {...clipboardAttributes}
          data-prompt-mention-kind={variant}
          onClick={activate}
          title={title}
        >
          {labelNode}
        </button>
      );
    }
  }

  return (
    <span
      className={mentionPillClassName(false, resource)}
      {...clipboardAttributes}
      data-prompt-mention-kind={variant}
      title={title}
    >
      {labelNode}
    </span>
  );
}

export function resolveThreadMentionResource(
  mentions: readonly PromptTextMention[],
  threadId: string,
): PromptMentionResource {
  for (const mention of mentions) {
    if (
      mention.resource.kind === "thread" &&
      mention.resource.threadId === threadId
    ) {
      return mention.resource;
    }
  }

  return { kind: "thread", threadId, label: threadId };
}
