import { useEffect, useMemo, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  experimental_useAppNavigate,
  experimental_usePluginId,
  usePluginResource,
  useRealtime,
  useRpc,
  type ExperimentalNeedsYouItem,
} from "@omnyo/plugin-sdk/app";
import type { rpcContract } from "./contract.js";

const changed = "omnyo:git-review-dismissal";

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(changed, notify);

  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(changed, notify);
  };
}

function readDismissal(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function weekOfScan(since: number) {
  const date = new Date(since);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));

  return date.toISOString().slice(0, 10);
}

export function useGitCleanupNeedsYou(
  panel: string,
): readonly ExperimentalNeedsYouItem[] {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const key = `${experimental_usePluginId()}:git-cleanup-week`;

  const marker = useSyncExternalStore(
    subscribe,
    () => readDismissal(key),
    () => null,
  );

  const {
    data: review,
    error,
    invalidate,
  } = usePluginResource({
    key: ["git-cleanup-review"],
    load: () => rpc.call("getGitReview"),
  });

  useRealtime("scan-changed", invalidate);

  const since = review ? Date.parse(review.checkedAt) : 0;
  useEffect(() => {
    if (error || !Number.isFinite(since)) {
      toast.error("Couldn’t load the Git cleanup review.", { id: key });
    } else if (review?.items.length && marker === undefined) {
      toast.error("Can’t save Git cleanup dismissals on this device.", {
        id: key,
      });
    }
  }, [error, key, marker, review, since]);

  return useMemo((): readonly ExperimentalNeedsYouItem[] => {
    if (error || !review?.items.length || !Number.isFinite(since)) return [];
    const week = weekOfScan(since);

    if (marker?.startsWith(`${week}:`)) return [];

    const count = review.items.length;
    const projects = new Set(review.items.map((item) => item.projectId)).size;

    return [
      {
        id: `git-cleanup-${week}`,
        space: "tools",
        kind: "action",
        title: "Review branches and pull requests",
        description: `Weekly Git cleanup · ${count} ${count === 1 ? "item" : "items"} in ${projects} ${projects === 1 ? "project" : "projects"}`,
        projectId: null,
        since,
        open: () => navigate.toPluginPanel(panel, { subPath: "worktrees" }),
        dismiss: async () => {
          const storage = window.localStorage;

          if (storage.getItem(key) !== marker)
            throw new Error("The review changed. Try again.");
          const token = `${week}:${crypto.randomUUID()}`;
          storage.setItem(key, token);
          window.dispatchEvent(new Event(changed));

          return () => {
            if (storage.getItem(key) !== token) return;
            storage.removeItem(key);
            window.dispatchEvent(new Event(changed));
          };
        },
      },
    ];
  }, [error, key, marker, navigate, panel, review, since]);
}
