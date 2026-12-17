import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { PluginPanelFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import {
  type RunSideChat,
  SIDE_CHAT_PLUGIN_ID,
  SIDE_CHAT_PLUGIN_PANEL_ACTION_ID,
} from "@/lib/side-chat-plugin";

export const pendingSideChatTab: PluginPanelFixedPanelTab = {
  id: "pending-side-chat",
  kind: "plugin-panel",
  pluginId: SIDE_CHAT_PLUGIN_ID,
  actionId: SIDE_CHAT_PLUGIN_PANEL_ACTION_ID,
  title: "Side chat",
  paramsJson: null,
};

export function usePendingSideChat(
  threadId: string,
  activeTabId: string | null,
) {
  const [pending, setPending] = useState(false);
  const current = useRef<{ key: string } | null>(null);

  const dismiss = useCallback(() => {
    current.current = null;
    setPending(false);
  }, []);

  useLayoutEffect(() => dismiss, [activeTabId, dismiss, threadId]);

  const runSideChat = useCallback<RunSideChat>(
    async (key, launch) => {
      if (current.current?.key === key) return;
      const request = { key };
      current.current = request;
      setPending(true);
      const isCurrent = () => current.current === request;

      try {
        await launch(isCurrent);
      } finally {
        if (isCurrent()) dismiss();
      }
    },
    [dismiss],
  );

  return { runSideChat, dismiss, pending };
}
