import type { ReactElement } from "react";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { defineSplit } from "@/lib/define-split";
import type { ThreadDetailPromptAreaProps } from "./ThreadDetailPromptArea";

// INVARIANT: Keep the editor engine behind the same split as the composer.
let pool:
  | typeof import("@/components/promptbox/editor/prompt-editor-pool")
  | undefined;

export function hasWarmPromptEditor() {
  return pool?.hasWarmPromptEditor() ?? false;
}

export const ThreadDetailPromptArea = defineSplit<
  ThreadDetailPromptAreaProps & { loadingComposer: ReactElement }
>({
  id: "thread-composer",
  load: async () => {
    const [area, editors] = await Promise.all([
      import("./ThreadDetailPromptArea"),
      import("@/components/promptbox/editor/prompt-editor-pool"),
    ]);

    pool = editors;

    return area.ThreadDetailPromptArea;
  },
  loading: ({ loadingComposer }) => loadingComposer,
});

export function preloadThreadComposer(threadId: string) {
  if (!threadId || isPendingChatId(threadId)) return;

  if (ThreadDetailPromptArea.isLoaded()) pool?.schedulePromptEditorWarmup();
  else
    void ThreadDetailPromptArea.preload().then(() =>
      pool?.schedulePromptEditorWarmup(),
    );
}
