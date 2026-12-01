import type { QueryClient } from "@tanstack/react-query";
import type {
  TerminalListResponse,
  TerminalSession,
} from "@omnyo/server-contract";
import {
  allTerminalsQueryKeyPrefix,
  terminalsQueryKey,
  type TerminalQueryScope,
} from "../queries/query-keys";

interface TerminalSessionCacheArgs {
  queryClient: QueryClient;
  session: TerminalSession;
}

interface CloseTerminalSessionCacheArgs extends TerminalSessionCacheArgs {
  terminalId: string;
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
