import { useContext, useEffect, useState } from "react";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { appQueryClient } from "@/lib/app-query-client";
import { getServerChoices, type ServerChoice } from "@/lib/server-choices";
import {
  applyServerChoices,
  SERVER_CHOICES_QUERY_KEY,
} from "./cache-owners/server-choices-cache-owner";

const SERVER_CHOICES_STALE_MS = 5 * 60_000;

export function useServerChoices() {
  const [capability] = useState(getServerChoices);
  const contextClient = useContext(QueryClientContext);
  const queryClient = contextClient ?? appQueryClient;
  const hasProvider = contextClient !== undefined;

  const query = useQuery<ServerChoice[]>(
    {
      queryKey: SERVER_CHOICES_QUERY_KEY,
      queryFn: () => capability?.list() ?? Promise.resolve([]),
      enabled: hasProvider && capability !== null,
      staleTime: SERVER_CHOICES_STALE_MS,
      refetchOnWindowFocus: false,
    },
    queryClient,
  );

  const [fallbackChoices, setFallbackChoices] = useState<ServerChoice[]>([]);

  useEffect(() => {
    if (capability === null) return;
    let disposed = false;
    let receivedEvent = false;

    const unsubscribe = capability.subscribe((choices) => {
      receivedEvent = true;

      if (disposed) return;

      if (hasProvider) {
        applyServerChoices({ queryClient, choices });
      } else {
        setFallbackChoices(choices);
      }
    });

    if (!hasProvider) {
      void capability
        .list()
        .then((choices) => {
          if (!disposed && !receivedEvent) setFallbackChoices(choices);
        })
        .catch(() => undefined);
    }

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [capability, hasProvider, queryClient]);

  return {
    choices: hasProvider ? (query.data ?? []) : fallbackChoices,
    select: capability?.select,
  };
}
