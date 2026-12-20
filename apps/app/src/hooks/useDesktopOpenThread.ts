import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ThreadOpenSplit } from "@omnyo/server-contract";
import { useLatestRef } from "@/hooks/useLatestRef";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import type { ThreadRoutePathArgs } from "@/lib/route-paths";
import { resolveThreadOpenProject } from "./queries/thread-queries";

export function useDesktopOpenThread(args: {
  threads: readonly { id: string; projectId: string }[];
  openThread: (thread: ThreadRoutePathArgs, split: ThreadOpenSplit) => void;
  navigate: (path: string) => unknown;
}): void {
  const queryClient = useQueryClient();
  const threadsRef = useLatestRef(args.threads);
  const { navigate, openThread } = args;

  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();

    if (!desktop?.onOpenThread) return;

    let cancelPendingOpen: (() => void) | undefined;

    const unsubscribe = desktop.onOpenThread((threadId) => {
      cancelPendingOpen?.();

      const listed = threadsRef.current.find(
        (thread) => thread.id === threadId,
      );

      cancelPendingOpen = resolveThreadOpenProject(
        queryClient,
        threadId,
        (projectId) => {
          if (projectId === undefined)
            navigate(`/threads/${encodeURIComponent(threadId)}`);
          else openThread({ projectId, threadId }, "replace");
        },
        listed?.projectId,
      );
    });

    return () => {
      cancelPendingOpen?.();
      unsubscribe();
    };
  }, [navigate, openThread, queryClient, threadsRef]);
}
