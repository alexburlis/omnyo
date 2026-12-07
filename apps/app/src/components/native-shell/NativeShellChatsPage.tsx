import { useEffect } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { useAppCommandRunner } from "@/components/commands/AppCommandProvider";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { PluginThreadList } from "@/components/sidebar/PluginThreadList";
import { useThreadListReplacement } from "@/components/sidebar/threadListProvider";
import {
  INBOX_SIDEBAR_SCOPE,
  useSetSidebarScope,
} from "@/components/sidebar/sidebarScope";
import { ThreadActionSurfaceVisibility } from "@/lib/thread-actions/thread-action-registry";
import {
  NATIVE_SHELL_NAV_BUTTON_CLASS,
  NativeShellPage,
} from "./NativeShellPage";
import { catalogThreads, summarizeChats } from "./native-shell-model";

const STAY_ON_PAGE = () => {};

export function NativeShellChatsPage() {
  const replacement = useThreadListReplacement();
  const setSidebarScope = useSetSidebarScope();
  const { data: catalog } = useSidebarNavigation();
  const commands = useAppCommandRunner();

  /**
   * The iPhone has no project rail, so the Chats tab always lists every
   * project, each under its own header.
   */
  useEffect(() => setSidebarScope(INBOX_SIDEBAR_SCOPE), [setSidebarScope]);

  const summary =
    catalog === undefined ? null : summarizeChats(catalogThreads(catalog));

  return (
    <NativeShellPage
      title="Chats"
      testId="native-shell-chats"
      actions={
        <button
          type="button"
          aria-label="New chat"
          className={NATIVE_SHELL_NAV_BUTTON_CLASS}
          onClick={() => commands.dispatch("thread.new", null)}
        >
          <Icon name="Edit" className="size-[22px]" />
        </button>
      }
      subtitle={
        summary === null ||
        (summary.needs === 0 && summary.running === 0) ? undefined : (
          <ChatSummary {...summary} />
        )
      }
    >
      <ThreadActionSurfaceVisibility visible>
        <PluginThreadList replacement={replacement} onNavigate={STAY_ON_PAGE} />
      </ThreadActionSurfaceVisibility>
    </NativeShellPage>
  );
}

function ChatSummary({ needs, running }: { needs: number; running: number }) {
  return (
    <>
      {needs > 0 ? (
        <span className="font-semibold text-attention-text">
          {needs} {needs === 1 ? "needs" : "need"} you
        </span>
      ) : null}
      {needs > 0 && running > 0 ? " · " : null}
      {running > 0 ? `${running} running` : null}
    </>
  );
}
