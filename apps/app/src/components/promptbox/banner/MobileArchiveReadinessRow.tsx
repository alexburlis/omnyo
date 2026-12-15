import { useRef, useState, type ReactElement } from "react";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import type { ThreadWithRuntime, ThreadWorkSummary } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { Button } from "@omnyo/shared-ui/button";
import { useThreadActions } from "@/lib/thread-actions/thread-actions-context";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  SIDEBAR_NAVIGATION_QUERY_KEY,
  threadQueryKey,
  threadDetailBootstrapQueryKey,
} from "@/hooks/queries/query-keys";
import { INBOX_SNAPSHOT_QUERY_KEY } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { showMutationErrorToast } from "@/lib/mutation-errors";
import { sdk } from "@/lib/sdk";

type ArchiveThread = ThreadWithRuntime & { work?: ThreadWorkSummary | null };

const dismissalSchema = z.object({
  threadId: z.string(),
  dismissed: z.boolean(),
});

export function useMobileArchiveReadinessRow(
  thread: ArchiveThread,
  enabled: boolean,
): ReactElement | null {
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const work = thread.work;

  if (
    !enabled ||
    thread.archivedAt !== null ||
    work?.primary.label !== "ready-to-archive" ||
    !work.archive.recommended ||
    !work.archive.eligible
  )
    return null;

  const key = JSON.stringify([thread.id, work.basis]);

  return key === dismissedKey ? null : (
    <ArchiveSuggestion
      key={key}
      thread={thread}
      onDismiss={() => setDismissedKey(key)}
    />
  );
}

function ArchiveSuggestion({
  thread,
  onDismiss,
}: {
  thread: ArchiveThread;
  onDismiss: () => void;
}) {
  const { requestArchive } = useThreadActions();
  const queryClient = useQueryClient();
  const plugins = usePluginList({ enabled: true });
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const tidy = plugins.data?.plugins.find((entry) => entry.id === "tidy");

  const run = async (operation: "dismiss" | "archive") => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);

    try {
      if (operation === "archive") {
        await requestArchive(thread);
      } else {
        if (plugins.data === undefined)
          throw new Error("Couldn’t check archive dismissal availability.");

        if (tidy?.enabled) {
          const result = await sdk.plugins.callRpc({
            pluginId: "tidy",
            method: "dismiss",
            input: { threadId: thread.id },
            outputSchema: dismissalSchema,
          });

          if (result.threadId !== thread.id)
            throw new Error("Archive dismissal returned a different chat.");

          await Promise.all([
            queryClient.invalidateQueries({
              queryKey: threadQueryKey(thread.id),
            }),
            queryClient.invalidateQueries({
              queryKey: threadDetailBootstrapQueryKey(thread.id),
            }),
            queryClient.invalidateQueries({
              queryKey: [SIDEBAR_NAVIGATION_QUERY_KEY],
            }),
            queryClient.invalidateQueries({
              queryKey: INBOX_SNAPSHOT_QUERY_KEY,
            }),
          ]);
        }

        onDismiss();
      }
    } catch (error) {
      showMutationErrorToast({
        error,
        fallbackMessage:
          operation === "archive"
            ? "Couldn’t archive this chat."
            : "Couldn’t dismiss the archive suggestion.",
        ...(operation === "archive"
          ? { lifecycleOperation: "archive_thread" }
          : {}),
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <MobileArchiveReadinessRow
      busy={busy}
      onNotReady={() => void run("dismiss")}
      onArchive={() => void run("archive")}
    />
  );
}

export function MobileArchiveReadinessRow({
  busy = false,
  onNotReady,
  onArchive,
}: {
  busy?: boolean;
  onNotReady: () => void;
  onArchive: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Ready to archive"
      className="flex min-h-10 min-w-0 flex-wrap items-center justify-center gap-1 rounded-xl bg-surface-recessed px-1"
    >
      <span className="min-w-0 truncate px-1 text-xs font-medium">
        Ready to archive
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="min-h-9 gap-1 px-2"
        disabled={busy}
        onClick={onNotReady}
      >
        <Icon name="Clock" aria-hidden="true" className="size-3.5" />
        Not ready
      </Button>
      <Button
        type="button"
        variant="default"
        size="xs"
        className="min-h-9 gap-1 px-2"
        disabled={busy}
        onClick={onArchive}
      >
        <Icon name="Archive" aria-hidden="true" className="size-3.5" />
        Archive
      </Button>
    </div>
  );
}
