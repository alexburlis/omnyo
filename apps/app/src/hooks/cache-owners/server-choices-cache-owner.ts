import type { QueryClient } from "@tanstack/react-query";
import type { ServerChoice } from "@/lib/server-choices";
import { setQueryDataOverInFlightFetch } from "./cache-effect-utils";

export const SERVER_CHOICES_QUERY_KEY = ["serverChoices"] as const;

export function applyServerChoices(args: {
  queryClient: QueryClient;
  choices: ServerChoice[];
}): void {
  setQueryDataOverInFlightFetch<ServerChoice[]>(
    args.queryClient,
    SERVER_CHOICES_QUERY_KEY,
    args.choices,
  );
}
