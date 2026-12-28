import { isPromptDraftEmpty } from "@omnyo/client-core";
import type { ThreadAttentionSnapshot } from "@omnyo/domain";
import type { ResourceVisibilityResponse } from "@omnyo/server-contract";
import { useQueryClient } from "@tanstack/react-query";
import { ComposerPanelSlot } from "@/components/promptbox/ComposerPanels";
import {
  getCompactFollowUpPromptPlaceholder,
  getFollowUpPromptPlaceholder,
  shouldOfferMobileArchive,
} from "@/components/promptbox/follow-up-placeholder";
import { sharingVisibilityQueryKey } from "@/hooks/cache-owners/sharing-cache-owner";
import {
  type ThreadComposerModelSource,
  usePreloadThreadComposerModels,
} from "@/hooks/queries/system-queries";
import { threadAttentionQueryKey } from "@/hooks/cache-owners/thread-attention-cache-owner";
import {
  type PromptDraftController,
  usePromptDraftSnapshot,
} from "@/hooks/usePromptDraftStorage";
import {
  recallComposerBoxHeight,
  recallReadOnlyFooterHeight,
} from "@/lib/composer-footer-height-memory";
import type { ThreadDetailPromptAreaProps } from "./ThreadDetailPromptArea";

function PreloadModels(source: ThreadComposerModelSource) {
  usePreloadThreadComposerModels(source);

  return null;
}

interface LoadingReply {
  thread: ThreadDetailPromptAreaProps["thread"];
  draft: Pick<PromptDraftController, "getCurrent" | "subscribe">;
  hasTeam: boolean | undefined;
}

function LoadingReplyHint({
  thread,
  draft,
  hasTeam,
  compact,
}: LoadingReply & { compact: boolean }) {
  const client = useQueryClient();
  const snapshot = usePromptDraftSnapshot(draft);

  if (!isPromptDraftEmpty(snapshot) || hasTeam === undefined) {
    return null;
  }

  if (hasTeam) {
    const permission = client.getQueryData<ResourceVisibilityResponse>(
      sharingVisibilityQueryKey("thread", thread.id),
    )?.effectivePermission;

    if (permission !== "owner" && permission !== "edit") return null;
  }

  const questions = client.getQueryData<ThreadAttentionSnapshot>(
    threadAttentionQueryKey,
  )?.questions;

  if (
    questions?.some(
      (entry) =>
        entry.threadId === thread.id &&
        (compact || entry.question.mode === "required"),
    ) ||
    (compact && shouldOfferMobileArchive(thread.work))
  ) {
    return null;
  }

  const status =
    thread.status === "stopping" ? "stopping" : thread.runtime.displayStatus;

  return (
    <span
      aria-hidden="true"
      data-composer-loading-hint=""
      className="block truncate px-4 pt-2.5 text-[16px] font-light leading-[21px] text-subtle-foreground md:pt-2 md:text-base md:leading-[1.7]"
    >
      {compact
        ? getCompactFollowUpPromptPlaceholder(status)
        : getFollowUpPromptPlaceholder(status)}
    </span>
  );
}

export function ThreadComposerPlaceholder({
  threadId,
  hasComposer,
  isCompactViewport,
  isCoarsePointer,
  isRoomyPane,
  includePanelsSlot = false,
  models,
  reply,
}: {
  threadId: string;
  hasComposer: boolean;
  isCompactViewport: boolean;
  isCoarsePointer: boolean;
  isRoomyPane: boolean;
  includePanelsSlot?: boolean;
  models?: ThreadComposerModelSource;
  reply?: LoadingReply;
}) {
  const bucket = {
    compact: isCompactViewport,
    coarse: isCoarsePointer,
    roomy: isRoomyPane,
  };

  if (!hasComposer) {
    const remembered = recallReadOnlyFooterHeight(threadId, bucket);

    return (
      <div
        aria-label="Loading chat controls"
        role="status"
        style={
          remembered === null ? undefined : { minHeight: `${remembered}px` }
        }
      />
    );
  }

  const remembered = recallComposerBoxHeight(threadId, bucket);
  const height = remembered === null ? undefined : { minHeight: remembered };

  return (
    <div
      data-app-composer-role="primary"
      data-has-prompt="true"
      data-has-dock-surface="true"
      className="[--composer-gap:0.5rem]"
    >
      {models ? <PreloadModels {...models} /> : null}
      <div
        data-follow-up-composer-anchor=""
        data-composer-prompt-placeholder=""
        className="flex flex-col"
        style={isCompactViewport ? height : undefined}
      >
        <div data-composer-placeholder-strip="">
          {includePanelsSlot ? <ComposerPanelSlot /> : null}
        </div>
        <div
          aria-label="Loading composer"
          role="status"
          className="thread-composer-placeholder pointer-events-none mt-auto shrink-0 select-none"
          style={isCompactViewport ? undefined : height}
        >
          {reply ? (
            <LoadingReplyHint {...reply} compact={isCompactViewport} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
