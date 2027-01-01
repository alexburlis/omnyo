import type { RefObject } from "react";
import {
  NewThreadComposer,
  type NewThreadComposerState,
} from "@/components/promptbox/NewThreadComposer";
import type { PromptBoxHandle } from "@/components/promptbox/PromptBoxInternal";
import { useRootComposeProjectId } from "@/lib/root-compose-selection";
import { useNewThreadSurfaceOptions } from "@/views/new-chat/useNewThreadSurfaceOptions";
import { useOpenThreadInLayout } from "@/views/thread-detail/useOpenThreadInLayout";
import { usePendingChatSubmission } from "@/views/usePendingChatSubmission";

export type LauncherCloseReason = "opened" | "submitted" | "dismissed";

export interface LauncherComposerProps {
  focusRequest: number;
  promptBoxRef: RefObject<PromptBoxHandle | null>;
  onClose: (reason: LauncherCloseReason) => void;
  onUnopenedFailure: (error: unknown) => void;
}

export function LauncherComposer({
  focusRequest,
  promptBoxRef,
  onClose,
  onUnopenedFailure,
}: LauncherComposerProps) {
  const [projectId, setProjectId] = useRootComposeProjectId();
  const openThread = useOpenThreadInLayout();

  const { handleSubmit } = usePendingChatSubmission({
    projectId,
    isActiveSurface: true,
    open: (thread) => {
      onClose("opened");
      openThread(thread, "replace");
    },
    onUnopenedFailure,
  });

  return (
    <NewThreadComposer
      projectId={projectId}
      onProjectChange={setProjectId}
      draftStorage={{ kind: "new-thread" }}
      selectionScope="new-thread"
      preferReadyProviderWhenUnset
      focusRequest={focusRequest}
      onSubmit={(request) => {
        const submitted = handleSubmit(request);

        onClose("submitted");

        return submitted;
      }}
    >
      {(composer) => (
        <LauncherSurface composer={composer} promptBoxRef={promptBoxRef} />
      )}
    </NewThreadComposer>
  );
}

function LauncherSurface({
  composer,
  promptBoxRef,
}: {
  composer: NewThreadComposerState;
  promptBoxRef: RefObject<PromptBoxHandle | null>;
}) {
  const { dialog, ...surfaceOptions } = useNewThreadSurfaceOptions(composer);

  return (
    <div data-new-chat-launcher="" className="min-w-0 px-3 pb-3">
      {composer.renderPromptBox({
        ...surfaceOptions,
        id: "new-chat-launcher-prompt",
        placeholder: "What would you like to work on?",
        autoFocus: true,
        focusOnTouch: true,
        mentionMenuPlacement: "bottom",
        allowNoProject: true,
        selectionLayout: "dock",
        promptBoxRef,
      })}
      {dialog}
    </div>
  );
}
