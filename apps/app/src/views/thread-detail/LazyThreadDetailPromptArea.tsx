import { ComposerPanelSlot } from "@/components/promptbox/ComposerPanels";
import { schedulePromptEditorWarmup } from "@/components/promptbox/editor/prompt-editor-pool";
import {
  recallComposerBoxHeight,
  recallReadOnlyFooterHeight,
} from "@/lib/composer-footer-height-memory";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { defineSplit } from "@/lib/define-split";
import type { ThreadDetailPromptAreaProps } from "./ThreadDetailPromptArea";

export const loadingComposer = (
  <div
    data-app-composer-role="primary"
    data-has-prompt="true"
    data-has-dock-surface="true"
    className="flex flex-col gap-(--composer-gap) [--composer-gap:0.5rem] md:gap-0"
  >
    <div
      aria-label="Loading composer"
      role="status"
      data-composer-prompt-placeholder=""
      className="thread-composer-placeholder"
    />
  </div>
);

export function ThreadComposerPlaceholder({
  threadId,
  hasComposer,
  isCompactViewport,
  isCoarsePointer,
  isRoomyPane,
  includePanelsSlot = false,
}: {
  threadId: string;
  hasComposer: boolean;
  isCompactViewport: boolean;
  isCoarsePointer: boolean;
  isRoomyPane: boolean;
  includePanelsSlot?: boolean;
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

  return (
    <div
      data-app-composer-role="primary"
      data-has-prompt="true"
      data-has-dock-surface="true"
      className="flex flex-col gap-(--composer-gap) [--composer-gap:0.5rem] md:gap-0"
    >
      {includePanelsSlot ? <ComposerPanelSlot /> : null}
      <div
        aria-label="Loading composer"
        role="status"
        data-composer-prompt-placeholder=""
        className="thread-composer-placeholder"
        style={
          remembered === null ? undefined : { minHeight: `${remembered}px` }
        }
      />
    </div>
  );
}

export const ThreadDetailPromptArea = defineSplit<ThreadDetailPromptAreaProps>({
  id: "thread-composer",
  load: () =>
    import("./ThreadDetailPromptArea").then(
      (module) => module.ThreadDetailPromptArea,
    ),
  loading: () => loadingComposer,
});

export function preloadThreadComposer(threadId: string) {
  if (!threadId || isPendingChatId(threadId)) return;

  schedulePromptEditorWarmup();

  if (ThreadDetailPromptArea.isLoaded()) return;
  void ThreadDetailPromptArea.preload();
}
