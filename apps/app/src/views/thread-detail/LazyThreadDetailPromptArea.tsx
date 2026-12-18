import { isPendingChatId } from "@/lib/pending-chat-creations";
import { defineSplit } from "@/lib/define-split";
import type { ThreadDetailPromptAreaProps } from "./ThreadDetailPromptArea";

export const loadingComposer = (
  <div
    aria-label="Loading composer"
    role="status"
    className="thread-composer-placeholder"
  />
);

export const ThreadDetailPromptArea = defineSplit<ThreadDetailPromptAreaProps>({
  id: "thread-composer",
  load: () =>
    import("./ThreadDetailPromptArea").then(
      (module) => module.ThreadDetailPromptArea,
    ),
  loading: () => loadingComposer,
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
