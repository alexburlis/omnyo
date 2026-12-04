import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  TerminalListResponse,
  TerminalSession,
} from "@omnyo/server-contract";
import {
  allTerminalsQueryKeyPrefix,
  terminalsQueryKey,
  type TerminalQueryScope,
} from "../queries/query-keys";
import { evictTerminalRuntime } from "@/lib/terminal-runtime-cache";

interface TerminalSessionCacheArgs {
  queryClient: QueryClient;
  session: TerminalSession;
}

interface CloseTerminalSessionCacheArgs extends TerminalSessionCacheArgs {
  terminalId: string;
}

export interface TerminalSessionTransaction {
  snapshots: [QueryKey, TerminalListResponse | undefined][];
}

function upsertTerminalSession(
  current: TerminalListResponse | undefined,
  session: TerminalSession,
): TerminalListResponse {
  if (!current) {
    return { sessions: [session] };
  }

  const existingIndex = current.sessions.findIndex(
    (existingSession) => existingSession.id === session.id,
  );

  if (existingIndex === -1) {
    return { sessions: [...current.sessions, session] };
  }

  return {
    sessions: current.sessions.map((existingSession) =>
      existingSession.id === session.id ? session : existingSession,
    ),
  };
}

function removeTerminalSession(
  current: TerminalListResponse | undefined,
  terminalId: string,
): TerminalListResponse | undefined {
  if (!current) {
    return current;
  }

  const sessions = current.sessions.filter((session) => {
    return session.id !== terminalId;
  });

  if (sessions.length === current.sessions.length) {
    return current;
  }

  return { sessions };
}

function terminalScopesForSession(
  session: TerminalSession,
): TerminalQueryScope[] {
  if (session.threadId !== null) {
    return [{ kind: "thread", threadId: session.threadId }];
  }

  if (session.environmentId !== null) {
    return [{ kind: "environment", environmentId: session.environmentId }];
  }

  return [
    { kind: "host_path", hostId: session.hostId },
    { kind: "host_path", hostId: session.hostId, cwd: session.initialCwd },
  ];
}

export function applyTerminalSessionUpsert({
  queryClient,
  session,
}: TerminalSessionCacheArgs): void {
  const scopes = terminalScopesForSession(session);

  for (const scope of scopes) {
    const queryKey = terminalsQueryKey(scope);

    queryClient.setQueryData<TerminalListResponse>(queryKey, (current) =>
      upsertTerminalSession(current, session),
    );
    queryClient.invalidateQueries({ queryKey });
  }
}

export function applyTerminalSessionMissing({
  queryClient,
  terminalId,
}: {
  queryClient: QueryClient;
  terminalId: string;
}): void {
  evictTerminalRuntime(terminalId);

  const affectedKeys = queryClient
    .getQueriesData<TerminalListResponse>({
      queryKey: allTerminalsQueryKeyPrefix(),
    })
    .filter(([, data]) =>
      data?.sessions.some((session) => session.id === terminalId),
    )
    .map(([queryKey]) => queryKey);

  if (affectedKeys.length === 0) {
    queryClient.setQueriesData<TerminalListResponse>(
      { queryKey: allTerminalsQueryKeyPrefix() },
      (current) => removeTerminalSession(current, terminalId),
    );
    queryClient.invalidateQueries({
      queryKey: allTerminalsQueryKeyPrefix(),
    });

    return;
  }

  for (const queryKey of affectedKeys) {
    queryClient.setQueryData<TerminalListResponse>(queryKey, (current) =>
      removeTerminalSession(current, terminalId),
    );
    queryClient.invalidateQueries({ queryKey });
  }
}

export function applyTerminalSessionClose({
  queryClient,
  session,
  terminalId,
}: CloseTerminalSessionCacheArgs): void {
  if (session.status === "exited") {
    evictTerminalRuntime(terminalId);
  }

  const scopes = terminalScopesForSession(session);

  for (const scope of scopes) {
    const queryKey = terminalsQueryKey(scope);

    queryClient.setQueryData<TerminalListResponse>(queryKey, (current) =>
      session.status === "exited"
        ? removeTerminalSession(current, terminalId)
        : upsertTerminalSession(current, session),
    );
    queryClient.invalidateQueries({ queryKey });
  }
}

function captureAffectedTerminalSnapshots(
  queryClient: QueryClient,
  terminalId: string,
): [QueryKey, TerminalListResponse | undefined][] {
  void queryClient.cancelQueries({ queryKey: allTerminalsQueryKeyPrefix() });

  return queryClient
    .getQueriesData<TerminalListResponse>({
      queryKey: allTerminalsQueryKeyPrefix(),
    })
    .filter(([, data]) =>
      data?.sessions.some((session) => session.id === terminalId),
    );
}

export function beginRenameTerminalSessionTransaction({
  queryClient,
  terminalId,
  title,
}: {
  queryClient: QueryClient;
  terminalId: string;
  title: string | null | undefined;
}): TerminalSessionTransaction {
  const snapshots = captureAffectedTerminalSnapshots(queryClient, terminalId);

  if (typeof title === "string") {
    for (const [queryKey] of snapshots) {
      queryClient.setQueryData<TerminalListResponse>(queryKey, (current) =>
        current
          ? {
              sessions: current.sessions.map((session) =>
                session.id === terminalId ? { ...session, title } : session,
              ),
            }
          : current,
      );
    }
  }

  return { snapshots };
}

export function beginCloseTerminalSessionTransaction({
  queryClient,
  terminalId,
}: {
  queryClient: QueryClient;
  terminalId: string;
}): TerminalSessionTransaction {
  const snapshots = captureAffectedTerminalSnapshots(queryClient, terminalId);

  for (const [queryKey] of snapshots) {
    queryClient.setQueryData<TerminalListResponse>(queryKey, (current) =>
      removeTerminalSession(current, terminalId),
    );
  }

  return { snapshots };
}

export function rollbackTerminalSessionTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: TerminalSessionTransaction | undefined;
}): void {
  if (!transaction) return;

  for (const [queryKey, snapshot] of transaction.snapshots) {
    queryClient.setQueryData(queryKey, snapshot);
  }
}
