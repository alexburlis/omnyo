import { useMemo, type ComponentType } from "react";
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
  promptDraft: PromptDraftController;
  promptBox: ComponentType<FollowUpPromptBoxProps>;
};

export function LiveDraftFollowUpPromptBox({
  attachments,
  composer,
  promptDraft,
  promptBox: PromptBox,
  ...props
}: LiveDraftFollowUpPromptBoxProps) {
  const draftStructure = usePromptDraftStructuralSnapshot(promptDraft);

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
            history: { ...composer.history, currentDraft: EMPTY_PROMPT_DRAFT },
            message: "",
            mentionRanges: EMPTY_MENTIONS,
            onChangeMessage: promptDraft.setTextAndMentions,
            draftController: promptDraft,
            draftStructure,
          },
    [composer, draftStructure, promptDraft],
  );

  return (
    <PromptBox
      {...props}
      attachments={draftAttachments}
      composer={draftComposer}
      voiceDraft={promptDraft}
    />
  );
}
