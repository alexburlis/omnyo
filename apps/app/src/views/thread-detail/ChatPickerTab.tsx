import { useState } from "react";
import { useStore } from "jotai";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { ThreadSearchPaletteMode } from "@/components/commands/LazyThreadSearchPaletteMode";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import {
  closeTab,
  findTabByContent,
  moveFocusToItem,
  replacePaneContent,
  type PaneContent,
} from "@/lib/split-layout";
import { usePaneContext } from "./PaneContext";
import { threadPaneContent } from "./splitThreadNavigation";

export function ChatPickerTab({
  content,
}: {
  content: Extract<PaneContent, { kind: "chat-picker" }>;
}) {
  const store = useStore();
  const commands = useAppCommandRunner();
  const pane = usePaneContext();
  const [query, setQuery] = useState("");

  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto pt-[min(10dvh,5rem)]">
      <div className="w-full max-w-[620px] shrink-0 rounded-2xl border border-border bg-background shadow-sm">
        <ThreadSearchPaletteMode
          query={query}
          onQueryChange={setQuery}
          picker={{
            isFocused: pane.isFocused,
            onNewChat: () => commands.dispatch("thread.new", null),
          }}
          onExit={() => {
            if (query !== "") setQuery("");
            else if (pane.onCloseTab && pane.activeTabId)
              pane.onCloseTab(pane.activeTabId);
            else pane.onRequestClose?.();
          }}
          onChoose={(open, row) => {
            const layout = store.get(splitLayoutAtom);

            if (!layout) return;
            const source = findTabByContent(layout.root, content);

            if (!source || source.pane.activeTabId !== source.tab.tabId) return;

            const thread = threadPaneContent(row);

            const next = findTabByContent(layout.root, thread)
              ? moveFocusToItem(
                  closeTab(layout, source.pane.paneId, source.tab.tabId),
                  thread,
                )
              : replacePaneContent(layout, source.pane.paneId, thread);

            store.set(splitLayoutAtom, next);
            open();
          }}
        />
      </div>
    </div>
  );
}
