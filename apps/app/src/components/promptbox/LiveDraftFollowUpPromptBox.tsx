import { memo, useMemo, type ComponentType } from "react";
import { emptyPromptDraftState } from "@omnyo/client-core";
import type { PromptTextMention } from "@omnyo/domain";
import {
  usePromptDraftStructuralSnapshot,
  type PromptDraftController,
} from "@/hooks/usePromptDraftStorage";
import type {
  FollowUpComposerProps,
  FollowUpPromptBoxProps,
} from "./FollowUpPromptBox";

const EMPTY_PROMPT_DRAFT = emptyPromptDraftState();

const EMPTY_MENTIONS: readonly PromptTextMention[] = [];

export type LiveDraftFollowUpComposerProps = Omit<
  FollowUpComposerProps,
  "history" | "message" | "mentionRanges" | "onChangeMessage"
> & {
  history: Omit<FollowUpComposerProps["history"], "currentDraft">;
};

type LiveDraftFollowUpPromptBoxProps = Omit<
  FollowUpPromptBoxProps,
  "attachments" | "composer" | "voiceDraft"
> & {
  attachments: Omit<FollowUpPromptBoxProps["attachments"], "items">;
  composer: LiveDraftFollowUpComposerProps | null;
  computeCanModifierSubmit?: (hasPromptDraftInput: boolean) => boolean;
  sendWouldQueueWhenHasInput?: boolean;
  promptDraft: PromptDraftController;
  promptBox: ComponentType<FollowUpPromptBoxProps>;
};

export const LiveDraftFollowUpPromptBox = memo(
  function LiveDraftFollowUpPromptBox({
    attachments,
    composer,
    computeCanModifierSubmit,
    sendWouldQueueWhenHasInput,
    promptDraft,
    promptBox: PromptBox,
    ...props
  }: LiveDraftFollowUpPromptBoxProps) {
    const draftStructure = usePromptDraftStructuralSnapshot(promptDraft);

    const hasPromptDraftInput =
      draftStructure.hasNonWhitespaceText ||
      draftStructure.attachments.length > 0 ||
      (attachments.pendingUploads?.length ?? 0) > 0;

    const draftAttachments = useMemo(
      () => ({ ...attachments, items: draftStructure.attachments }),
      [attachments, draftStructure.attachments],
    );

    const draftComposer = useMemo(
      () =>
        composer === null
          ? null
          : {
              ...composer,
              ...(computeCanModifierSubmit === undefined
                ? {}
                : {
                    canModifierSubmit:
                      computeCanModifierSubmit(hasPromptDraftInput),
                  }),
              ...(sendWouldQueueWhenHasInput === undefined
                ? {}
                : {
                    sendWouldQueue:
                      sendWouldQueueWhenHasInput && hasPromptDraftInput,
                  }),
              history: {
                ...composer.history,
                currentDraft: EMPTY_PROMPT_DRAFT,
              },
              message: "",
              mentionRanges: EMPTY_MENTIONS,
              onChangeMessage: promptDraft.setTextAndMentions,
              draftController: promptDraft,
              draftStructure,
            },
      [
        composer,
        computeCanModifierSubmit,
        draftStructure,
        hasPromptDraftInput,
        promptDraft,
        sendWouldQueueWhenHasInput,
      ],
    );

    return (
      <PromptBox
        {...props}
        attachments={draftAttachments}
        composer={draftComposer}
        voiceDraft={promptDraft}
      />
    );
  },
);
