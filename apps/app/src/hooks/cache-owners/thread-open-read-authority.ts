import { useSyncExternalStore } from "react";
import { getEnrolledChatReadScope } from "@/lib/enrolled-chat-read-scope";

export interface ThreadOpenReadAuthority {
  source?: "grant" | "live";
  expiresAt?: number;
  lastSyncedAt?: number;
  enrollment: string;
  memberId: string;
  runtimeId: string;
  key: string;
  projectIds: ReadonlySet<string>;
  threadIds: ReadonlySet<string>;
}

let current: ThreadOpenReadAuthority | null = null;

let lastScope: string | null = null;

const listeners = new Set<() => void>();

export function setThreadOpenReadAuthority(
  value: Omit<ThreadOpenReadAuthority, "key"> | null,
): void {
  const previous = current;
  current =
    value === null
      ? null
      : {
          ...value,
          projectIds:
            value.projectIds === previous?.projectIds
              ? previous.projectIds
              : new Set(value.projectIds),
          threadIds:
            value.threadIds === previous?.threadIds
              ? previous.threadIds
              : new Set(value.threadIds),
          key: JSON.stringify([
            value.enrollment,
            value.memberId,
            value.runtimeId,
          ]),
        };

  if (current) lastScope = current.key;

  for (const listener of listeners) listener();
}

export function getThreadOpenReadAuthority(
  threadId?: string,
): ThreadOpenReadAuthority | null {
  if (
    current === null ||
    (current.expiresAt !== undefined && current.expiresAt <= Date.now()) ||
    current.enrollment !== getEnrolledChatReadScope() ||
    (threadId !== undefined && !current.threadIds.has(threadId))
  )
    return null;

  return current;
}

export function subscribeThreadOpenReadAuthority(
  listener: () => void,
): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function useGrantedThreadReadOnly(threadId?: string): boolean {
  return useSyncExternalStore(
    subscribeThreadOpenReadAuthority,
    () => getThreadOpenReadAuthority(threadId)?.source === "grant",
    () => false,
  );
}

export function useGrantedReadTimestamp(): number | null {
  return useSyncExternalStore(
    subscribeThreadOpenReadAuthority,
    () => {
      const authority = getThreadOpenReadAuthority();

      return authority?.source === "grant"
        ? (authority.lastSyncedAt ?? null)
        : null;
    },
    () => null,
  );
}

export function captureThreadOpenReadCleanup():
  | { kind: "prune"; authority: ThreadOpenReadAuthority }
  | { kind: "purge"; scope: string | null } {
  const authority = getThreadOpenReadAuthority();

  return authority
    ? { kind: "prune", authority }
    : { kind: "purge", scope: lastScope };
}
