import { useEffect, useMemo } from "react";
import { toast } from "sonner";
import { errorMessage } from "../../shared/errors";
import {
  experimental_useAppNavigate,
  experimental_useScope,
  usePluginResource,
  useRealtime,
  useRpc,
  type ExperimentalNeedsYouItem,
  type ExperimentalPluginNavPanelBadge,
} from "@omnyo/plugin-sdk/app";
import type { tasksRpcContract } from "../../shared/contract";
import {
  DEFAULT_WORK_ROUTE,
  PANEL_PATH,
  tasksRouteToSubPath,
} from "../../shell/routes";

function useWorkReviewAttention() {
  const rpc = useRpc<typeof tasksRpcContract>();

  const resource = usePluginResource({
    key: ["work-review-attention"],
    load: () => rpc.call("listWorkReviewAttention", {}),
  });

  useRealtime("work:changed", () => resource.invalidate());
  useRealtime("tasks:changed", () => resource.invalidate());
  useRealtime("projects:changed", () => resource.invalidate());

  return resource;
}

export function useWorkNeedsYou(): readonly ExperimentalNeedsYouItem[] {
  const rpc = useRpc<typeof tasksRpcContract>();
  const navigate = experimental_useAppNavigate();
  const resource = useWorkReviewAttention();

  const items = useMemo(
    () =>
      (resource.data?.items ?? []).map((item): ExperimentalNeedsYouItem => ({
        id: item.key,
        space: "work",
        kind: "review",
        title: `Review PR #${item.number}`,
        description: `${item.taskKey} · ${item.title}`,
        projectId: item.appProjectId,
        since: item.observedOnly ? undefined : Date.parse(item.requestedAt),
        experimental_review: {
          repository: item.repo,
          number: item.number,
          reviewer: item.reviewerLogin,
          source: "work",
          archived: item.dismissed,
        },
        open: () =>
          navigate.toPluginPanel(PANEL_PATH, {
            subPath: tasksRouteToSubPath({
              ...DEFAULT_WORK_ROUTE,
              view: "needs_review",
              itemKey: item.taskKey,
            }),
          }),
        actions: [
          {
            label: "Review PR",
            run: () => {
              navigate.openUrl(item.url);
            },
          },
        ],
        dismiss: async () => {
          const { token } = await rpc.call("dismissNeedsYou", {
            key: item.key,
            requestedAt: item.requestedAt,
          });

          resource.invalidate();

          return async () => {
            if (token === null) return;

            await rpc.call("restoreNeedsYou", { key: item.key, token });
            resource.invalidate();
          };
        },
      })),
    [navigate, resource, rpc],
  );

  useEffect(() => {
    if (resource.error)
      toast.error(errorMessage(resource.error), {
        id: "work-review-attention",
      });
  }, [resource.error]);

  return items;
}

export function useWorkBadge(): ExperimentalPluginNavPanelBadge | null {
  const { projectId } = experimental_useScope();
  const resource = useWorkReviewAttention();

  const count =
    resource.data?.items.filter(
      (item) =>
        !item.dismissed &&
        (projectId === null || item.appProjectIds.includes(projectId)),
    ).length ?? 0;

  return count === 0 ? null : { count, tone: "attention" };
}
