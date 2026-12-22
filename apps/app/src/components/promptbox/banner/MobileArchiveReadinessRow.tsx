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
      className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-border bg-surface-raised-solid p-3 shadow-lift"
    >
      <div className="flex min-w-0 items-center gap-2 px-0.5">
        <Icon
          name="Archive"
          aria-hidden="true"
          className="size-4 shrink-0 text-subtle-foreground"
        />
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          Ready to archive
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button
          type="button"
          variant="soft"
          size="default"
          className="h-11 pointer-coarse:h-11 w-full gap-1.5 rounded-xl px-3 text-sm font-medium"
          disabled={busy}
          onClick={onNotReady}
        >
          <Icon name="Clock" aria-hidden="true" className="size-4" />
          Not ready
        </Button>
        <Button
          type="button"
          variant="default"
          size="default"
          className="h-11 pointer-coarse:h-11 w-full gap-1.5 rounded-xl px-3 text-sm font-medium"
          disabled={busy}
          onClick={onArchive}
        >
          <Icon name="Archive" aria-hidden="true" className="size-4" />
          Archive
        </Button>
      </div>
    </div>
  );
}
