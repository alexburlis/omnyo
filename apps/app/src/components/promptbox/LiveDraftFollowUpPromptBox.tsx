import { useMemo, type ComponentType } from "react";
import {
  usePromptDraftSnapshot,
  type PromptDraftController,
} from "@/hooks/usePromptDraftStorage";
import type {
  FollowUpComposerProps,
  FollowUpPromptBoxProps,
} from "./FollowUpPromptBox";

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
  const draft = usePromptDraftSnapshot(promptDraft);

  const draftAttachments = useMemo(
    () => ({ ...attachments, items: draft.attachments }),
    [attachments, draft.attachments],
  );

  const draftComposer = useMemo(
    () =>
      composer === null
        ? null
        : {
            ...composer,
            history: { ...composer.history, currentDraft: draft },
            message: draft.text,
            mentionRanges: draft.mentions,
            onChangeMessage: promptDraft.setTextAndMentions,
          },
    [composer, draft, promptDraft.setTextAndMentions],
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
