import { z } from "zod";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ExperimentalNeedsYouItem } from "@omnyo/plugin-sdk";
import {
  experimental_useAppNavigate,
  usePluginResource,
  useRealtime,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { RecordItem, rpcContract } from "./server";

const dismissedSchema = z.array(z.string());

const storageKey = "workdesk:needs-you:dismissed-approvals";

const changeEvent = "workdesk:changed";

const CHANGED_REFETCH_DEBOUNCE_MS = 1_000;

const readDismissed = () => {
  const raw = window.localStorage.getItem(storageKey);

  return raw === null ? [] : dismissedSchema.parse(JSON.parse(raw));
};

const dismissalKey = (item: RecordItem) =>
  JSON.stringify([item.id, item.revision]);

export function useWorkdeskNeedsYouItems(): readonly ExperimentalNeedsYouItem[] {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = experimental_useAppNavigate();
  const [revision, setRevision] = useState(0);

  const resource = usePluginResource({
    key: ["needs-you", "open-actions"],
    staleTime: 5_000,
    load: async () => {
      const page = (offset: number) =>
        rpc.call("list", {
          kind: "action",
          status: "open",
          projectId: "",
          since: null,
          until: null,
          search: "",
          importantOnly: false,
          offset,
          limit: 100,
        });

      const first = await page(0);

      const rest = await Promise.all(
        Array.from(
          { length: Math.max(0, Math.ceil(first.total / 100) - 1) },
          (_, index) => page((index + 1) * 100),
        ),
      );

      return [...first.items, ...rest.flatMap((result) => result.items)];
    },
  });

  const { invalidate } = resource;
  const changeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingInvalidate = useCallback(() => {
    if (changeTimerRef.current !== null) {
      clearTimeout(changeTimerRef.current);
      changeTimerRef.current = null;
    }
  }, []);

  const scheduleInvalidate = useCallback(() => {
    cancelPendingInvalidate();
    changeTimerRef.current = setTimeout(() => {
      changeTimerRef.current = null;
      invalidate();
    }, CHANGED_REFETCH_DEBOUNCE_MS);
  }, [cancelPendingInvalidate, invalidate]);

  const invalidateNow = useCallback(() => {
    cancelPendingInvalidate();
    invalidate();
  }, [cancelPendingInvalidate, invalidate]);

  useEffect(() => cancelPendingInvalidate, [cancelPendingInvalidate]);
  useRealtime("changed", scheduleInvalidate);
  useEffect(() => {
    window.addEventListener(changeEvent, invalidateNow);

    return () => window.removeEventListener(changeEvent, invalidateNow);
  }, [invalidateNow]);

  const dismissed = useMemo(() => {
    void revision;

    return readDismissed();
  }, [revision]);

  const data = resource.status === "error" ? undefined : resource.data;

  return useMemo(
    () =>
      (data ?? [])
        .filter(
          (item) =>
            item.kind === "action" &&
            item.status === "open" &&
            !dismissed.includes(dismissalKey(item)),
        )
        .map((item) => ({
          id: item.id,
          space: "tools" as const,
          kind: "action" as const,
          title: item.summary,
          description: item.reason,
          projectId: item.projectId,
          since: Date.parse(item.createdAt),
          open: () => navigate.toPluginPanel("overview"),
          dismiss: async () => {
            if (item.approval) {
              const key = dismissalKey(item);
              window.localStorage.setItem(
                storageKey,
                JSON.stringify([...new Set([...readDismissed(), key])]),
              );
              setRevision((value) => value + 1);

              return () => {
                window.localStorage.setItem(
                  storageKey,
                  JSON.stringify(readDismissed().filter((id) => id !== key)),
                );
                setRevision((value) => value + 1);
              };
            }

            await rpc.call("edit", { id: item.id, operation: "dismiss" });
            window.dispatchEvent(new Event(changeEvent));

            return async () => {
              await rpc.call("edit", { id: item.id, operation: "reopen" });
              window.dispatchEvent(new Event(changeEvent));
            };
          },
        })),
    [data, dismissed, navigate, rpc],
  );
}
