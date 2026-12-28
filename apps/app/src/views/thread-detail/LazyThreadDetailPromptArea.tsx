import type { ReactElement } from "react";
import { schedulePromptEditorWarmup } from "@/components/promptbox/editor/prompt-editor-pool";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { defineSplit } from "@/lib/define-split";
import type { ThreadDetailPromptAreaProps } from "./ThreadDetailPromptArea";

export const ThreadDetailPromptArea = defineSplit<
  ThreadDetailPromptAreaProps & { loadingComposer: ReactElement }
>({
  id: "thread-composer",
  load: () =>
    import("./ThreadDetailPromptArea").then(
      (module) => module.ThreadDetailPromptArea,
    ),
  loading: ({ loadingComposer }) => loadingComposer,
});

export function preloadThreadComposer(threadId: string) {
  if (!threadId || isPendingChatId(threadId)) return;

  schedulePromptEditorWarmup();

  if (ThreadDetailPromptArea.isLoaded()) return;
  void ThreadDetailPromptArea.preload();
}
