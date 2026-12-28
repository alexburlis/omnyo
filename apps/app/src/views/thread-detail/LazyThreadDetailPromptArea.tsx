import type { ReactElement } from "react";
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
  if (
    !threadId ||
    isPendingChatId(threadId) ||
    ThreadDetailPromptArea.isLoaded()
  )
    return;
  void ThreadDetailPromptArea.preload();
}
