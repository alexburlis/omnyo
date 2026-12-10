import { z } from "zod";
import { useCallback, useEffect, useMemo, useState } from "react";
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
    staleTime: 0,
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

  useRealtime(
    "changed",
    useCallback(() => {
      void resource.refresh();
    }, [resource.refresh]),
  );
  useEffect(() => {
    const update = () => {
      void resource.refresh();
    };

    window.addEventListener(changeEvent, update);

    return () => window.removeEventListener(changeEvent, update);
  }, [resource.refresh]);

  if (resource.status === "error")
    throw new Error("Workdesk actions are unavailable");

  const dismissed = useMemo(() => {
    void revision;

    return readDismissed();
  }, [revision]);

  const data = resource.data;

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
