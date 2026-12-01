import {
  listAccountServers,
  type AccountServerWithUrl,
  type ConnectCredential,
} from "@omnyo/connect-client";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { describeEnrollmentError, type EnrollmentFailure } from "./enrollment";

export type AccountServersState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; servers: AccountServerWithUrl[]; selfHandle: string }
  | { status: "error"; failure: EnrollmentFailure };

export function useAccountServers(credential: ConnectCredential | null): {
  state: AccountServersState;
  reload: () => void;
} {
  const serverUrl = credential?.serverUrl ?? null;
  const handle = credential?.handle ?? null;
  const secret = credential?.credential ?? null;
  const enabled = serverUrl !== null && handle !== null && secret !== null;

  const query = useQuery({
    queryKey: ["connect", "account-servers", serverUrl, handle, secret],
    enabled,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      if (serverUrl === null || handle === null || secret === null) {
        throw new Error("Missing connect credential");
      }

      const result = await listAccountServers({
        serverUrl,
        handle,
        credential: secret,
      });

      return {
        servers: result.servers,
        selfHandle: result.selfHandle,
      };
    },
  });

  const reload = useCallback(() => {
    void query.refetch();
  }, [query]);

  const state: AccountServersState = !enabled
    ? { status: "idle" }
    : query.data !== undefined
      ? {
          status: "ready",
          servers: query.data.servers,
          selfHandle: query.data.selfHandle,
        }
      : query.isError
        ? { status: "error", failure: describeEnrollmentError(query.error) }
        : { status: "loading" };

  return { state, reload };
}
