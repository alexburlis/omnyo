import { useEffect } from "react";
import {
  useInlineRename,
  useRenameController,
  type InlineRenameArgs,
  type InlineRenameEditorProps,
} from "@omnyo/shared-ui/inline-rename";
import { defineSplit } from "@/lib/define-split";
import { whenCriticalLoadsSettled } from "@/lib/split-load";

const InlineRenameEditor = defineSplit<InlineRenameEditorProps>({
  id: "sidebar-rename-editor",
  load: () =>
    import("@omnyo/shared-ui/inline-rename-editor").then(
      (module) => module.InlineRenameEditor,
    ),
  loading: ({ session }) => (
    <span role="status" className="min-w-0 flex-1 truncate">
      {session.name}
    </span>
  ),
});

let inlineRenamePreloadScheduled = false;

function scheduleInlineRenameEditorPreload(): void {
  if (inlineRenamePreloadScheduled || InlineRenameEditor.isLoaded()) return;
  inlineRenamePreloadScheduled = true;

  void whenCriticalLoadsSettled().then(() => {
    inlineRenamePreloadScheduled = false;

    if (!InlineRenameEditor.isLoaded()) {
      void InlineRenameEditor.preloadWhenIdle();
    }
  });
}

export function useSidebarRename(args: InlineRenameArgs) {
  const controller = useRenameController({ optimistic: true });

  useEffect(() => {
    scheduleInlineRenameEditorPreload();
  }, []);

  return useInlineRename(args, {
    controller,
    Editor: InlineRenameEditor,
    fitEditorToContent: true,
  });
}
