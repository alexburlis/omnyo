import { useEffect, useMemo, useSyncExternalStore } from "react";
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
import type { WorkReviewAttentionItem } from "../../shared/work-contract";
import {
  DEFAULT_WORK_ROUTE,
  PANEL_PATH,
  tasksRouteToSubPath,
} from "../../shell/routes";

/** Needs You and Work share an overlay keyed to a single review request. */
interface ReviewChange {
  key: string;
  requestedAt: string;
  dismissed: boolean;
  confirmedAt: number | null;
}

let changes: readonly ReviewChange[] = [];

let revision = 0;

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);

    if (!listeners.size) changes = [];
  };
}

function publish(next: readonly ReviewChange[]) {
  changes = next;

  for (const listener of listeners) listener();
}

async function changeReview<T>(
  item: WorkReviewAttentionItem,
  dismissed: boolean,
  send: () => Promise<T>,
  invalidate: () => void,
) {
  const change: ReviewChange = {
    key: item.key,
    requestedAt: item.requestedAt,
    dismissed,
    confirmedAt: null,
  };

  publish([...changes, change]);

  try {
    const result = await send();
    const confirmedAt = ++revision;
    publish(
      changes.map((current) =>
        current === change ? { ...current, confirmedAt } : current,
      ),
    );

    return result;
  } catch (error) {
    publish(changes.filter((current) => current !== change));
    throw error;
  } finally {
    invalidate();
  }
}

function useWorkReviewAttention() {
  const rpc = useRpc<typeof tasksRpcContract>();
  const edits = useSyncExternalStore(subscribe, () => changes);

  const resource = usePluginResource({
    key: ["work-review-attention"],
    load: async () => {
      const through = revision;

      return { through, ...(await rpc.call("listWorkReviewAttention", {})) };
    },
  });

  /** Only a read started after confirmation may retire a prediction. */
  const through = resource.data?.through;
  useEffect(() => {
    if (through === undefined) return;

    const remaining = changes.filter(
      (edit) => edit.confirmedAt === null || edit.confirmedAt > through,
    );

    if (remaining.length !== changes.length) publish(remaining);
  }, [through]);

  useRealtime("work:changed", () => resource.invalidate());
  useRealtime("tasks:changed", () => resource.invalidate());
  useRealtime("projects:changed", () => resource.invalidate());

  const items = useMemo(() => {
    if (!edits.length) return resource.data?.items;
    const latest = new Map(edits.map((change) => [change.key, change]));

    return resource.data?.items.map((item) => {
      const edit = latest.get(item.key);

      return edit?.requestedAt === item.requestedAt
        ? { ...item, dismissed: edit.dismissed }
        : item;
    });
  }, [edits, resource.data]);

  return { ...resource, items };
}

export function useWorkNeedsYou(): readonly ExperimentalNeedsYouItem[] {
  const rpc = useRpc<typeof tasksRpcContract>();
  const navigate = experimental_useAppNavigate();
  const resource = useWorkReviewAttention();

  const items = useMemo(
    () =>
      (resource.items ?? []).map((item): ExperimentalNeedsYouItem => ({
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
          const { token } = await changeReview(
            item,
            true,
            () =>
              rpc.call("dismissNeedsYou", {
                key: item.key,
                requestedAt: item.requestedAt,
              }),
            resource.invalidate,
          );

          return async () => {
            if (token === null) return;

            await changeReview(
              item,
              false,
              () => rpc.call("restoreNeedsYou", { key: item.key, token }),
              resource.invalidate,
            );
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
    resource.items?.filter(
      (item) =>
        !item.dismissed &&
        (projectId === null || item.appProjectIds.includes(projectId)),
    ).length ?? 0;

  return count === 0 ? null : { count, tone: "attention" };
}
