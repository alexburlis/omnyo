import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTEXT_CARD_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { appToast } from "@/components/ui/app-toast";
import {
  discardOutboxEntry,
  outboxEntriesForConversation,
  readOutboxChatAlias,
  readSendOutboxSnapshot,
  retryOutboxEntry,
  subscribeOutboxChatAliases,
  subscribeSendOutbox,
} from "@/lib/send-outbox/send-outbox";
import type { OutboxEntry } from "@/lib/send-outbox/send-outbox-entry";

function entryPreview(entry: OutboxEntry): string {
  const input =
    entry.action.kind === "new-thread"
      ? entry.action.thread.input
      : entry.action.message.input;

  const text = input
    .flatMap((item) => (item.type === "text" ? [item.text.trim()] : []))
    .filter((value) => value.length > 0)
    .join(" ");

  return text.length > 0 ? text : "Attached files";
}

function attachmentLabel(entry: OutboxEntry): string | null {
  const input =
    entry.action.kind === "new-thread"
      ? entry.action.thread.input
      : entry.action.message.input;

  const count = input.filter(
    (item) => item.type === "localFile" || item.type === "localImage",
  ).length;

  return count === 0 ? null : count === 1 ? "1 file" : `${count} files`;
}

function reportOutboxActionFailure(error: unknown): void {
  appToast.error("Could not update the waiting message.", {
    description: error instanceof Error ? error.message : undefined,
  });
}

export function useWaitingToSendEntries(
  conversationKey: string,
): OutboxEntry[] {
  const snapshot = useSyncExternalStore(
    subscribeSendOutbox,
    readSendOutboxSnapshot,
    readSendOutboxSnapshot,
  );

  return useMemo(
    () => outboxEntriesForConversation(snapshot, conversationKey),
    [conversationKey, snapshot],
  );
}

export function useOutboxCreatedChatId(pendingChatId: string): string | null {
  const [alias, setAlias] = useState<{
    pendingChatId: string;
    threadId: string;
  } | null>(null);

  useEffect(() => {
    let latestRead: Promise<string | null> | null = null;

    const refresh = () => {
      const read = readOutboxChatAlias(pendingChatId);
      latestRead = read;

      void read
        .then((threadId) => {
          if (read !== latestRead) return;
          setAlias(threadId === null ? null : { pendingChatId, threadId });
        })
        .catch(() => undefined);
    };

    const unsubscribe = subscribeOutboxChatAliases(refresh);
    refresh();

    return () => {
      latestRead = null;
      unsubscribe();
    };
  }, [pendingChatId]);

  return alias?.pendingChatId === pendingChatId ? alias.threadId : null;
}

export function WaitingToSendCard({
  entries,
  attachedToComposer = false,
}: {
  entries: OutboxEntry[];
  attachedToComposer?: boolean;
}) {
  const [confirmingDiscardId, setConfirmingDiscardId] = useState<string | null>(
    null,
  );

  if (entries.length === 0) {
    return null;
  }

  const content = (
    <div className="@container divide-y divide-border-hairline">
      {entries.map((entry) => {
        const paused = entry.state.kind === "paused";
        const files = attachmentLabel(entry);

        const pauseId =
          entry.state.kind === "paused" ? entry.state.pauseId : undefined;

        const confirmationId = pauseId ?? entry.submissionId;

        const isConfirmingDiscard =
          paused && confirmingDiscardId === confirmationId;

        return (
          <div
            key={entry.submissionId}
            role={paused ? "alert" : "status"}
            data-waiting-to-send={entry.state.kind}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs leading-5",
              attachedToComposer ? "px-3" : "px-2.5",
            )}
          >
            <div className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-1.5 @max-[26rem]:flex-wrap">
              <Icon
                name={paused ? "AlertCircle" : "Spinner"}
                className={cn(
                  "mr-0.5 size-3.5 shrink-0",
                  paused
                    ? "text-destructive-text"
                    : "animate-spin text-subtle-foreground",
                )}
                aria-hidden
              />
              <span className="min-w-8 truncate text-foreground @max-[26rem]:flex-1">
                {entryPreview(entry)}
              </span>
              <span
                aria-hidden="true"
                className="ml-0.5 shrink-0 text-subtle-foreground"
              >
                ·
              </span>
              {entry.state.kind === "paused" ? (
                <>
                  <span className="shrink-0 font-medium text-destructive-text">
                    Not sent
                  </span>
                  <span
                    className="min-w-0 truncate text-muted-foreground @max-[26rem]:order-last @max-[26rem]:line-clamp-2 @max-[26rem]:basis-full @max-[26rem]:whitespace-normal @max-[26rem]:pl-5.5"
                    title={entry.state.message}
                  >
                    {entry.state.message}
                  </span>
                </>
              ) : (
                <>
                  <span className="shrink-0 font-medium text-muted-foreground">
                    Waiting to send
                  </span>
                  <span className="min-w-0 truncate text-subtle-foreground @max-[26rem]:hidden">
                    Retrying automatically
                  </span>
                </>
              )}
              {files === null ? null : (
                <span className="inline-flex shrink-0 items-center gap-1 text-subtle-foreground">
                  <Icon
                    name="Paperclip"
                    className="size-3"
                    aria-hidden="true"
                  />
                  {files}
                </span>
              )}
            </div>
            {paused ? (
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="soft"
                  onClick={() => {
                    setConfirmingDiscardId(null);
                    void retryOutboxEntry(entry.submissionId, pauseId).catch(
                      reportOutboxActionFailure,
                    );
                  }}
                >
                  <Icon name="RotateCcw" aria-hidden="true" />
                  Try again
                </Button>
                {isConfirmingDiscard ? (
                  <>
                    <Button
                      type="button"
                      size="xs"
                      variant="destructive"
                      onClick={() => {
                        setConfirmingDiscardId(null);
                        void discardOutboxEntry(
                          entry.submissionId,
                          pauseId,
                        ).catch(reportOutboxActionFailure);
                      }}
                    >
                      Confirm discard
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setConfirmingDiscardId(null)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="text-muted-foreground"
                    onClick={() => setConfirmingDiscardId(confirmationId)}
                  >
                    Discard
                  </Button>
                )}
              </div>
            ) : null}
            {isConfirmingDiscard ? (
              <span className="basis-full text-subtle-foreground">
                Later messages in this chat may send immediately.
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  return (
    <section
      aria-label="Messages waiting to send"
      data-composer-queue-section={attachedToComposer ? "" : undefined}
      data-composer-outbox-section={attachedToComposer ? "" : undefined}
      data-composer-card={attachedToComposer ? undefined : ""}
      data-composer-card-tone={attachedToComposer ? undefined : "neutral"}
      className={attachedToComposer ? "min-w-0" : CONTEXT_CARD_CLASS}
    >
      {content}
    </section>
  );
}
