import { useCallback, useLayoutEffect, useRef } from "react";
import type { MacosPermissionKind } from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";

type Pane = MacosPermissionKind | "workerSetup" | "spotlight";

/** Only asynchronous host launches need a progress toast. A different host owns different requests. */
export function useMacosSettingsRequest(hostId: string | null) {
  const active = useRef(new Map<Pane, string | number>());

  useLayoutEffect(() => {
    const requests = active.current;

    return () => {
      for (const id of requests.values()) appToast.dismiss(id);
      requests.clear();
    };
  }, [hostId]);

  return useCallback(
    async (pane: Pane, open: () => Promise<{ opened: boolean }>) => {
      const requests = active.current;

      if (requests.has(pane)) return;

      const id = appToast.loading(
        pane === "workerSetup"
          ? "Opening worker setup…"
          : pane === "spotlight"
            ? "Opening Spotlight Privacy…"
            : "Opening System Settings…",
      );

      requests.set(pane, id);

      try {
        const result = await open();

        if (requests.get(pane) === id) return result;
      } catch (reason) {
        if (requests.get(pane) === id) throw reason;
      } finally {
        if (requests.get(pane) === id) {
          requests.delete(pane);
          appToast.dismiss(id);
        }
      }
    },
    [],
  );
}
