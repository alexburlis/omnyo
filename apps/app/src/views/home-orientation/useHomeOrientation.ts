import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { sdk } from "@/lib/sdk";
import { ownerFirstName } from "./home-orientation";

const HOME_OWNER_QUERY_KEY = ["home-orientation", "owner"] as const;

const HOME_OWNER_STALE_MS = 15 * 60_000;

const HOUR_CHECK_INTERVAL_MS = 60_000;

const ACCOUNT_PLUGIN_ID = "omnyo-account";

const ACCOUNT_STATUS_METHOD = "omnyo-account.v1.status";

const accountStatusSchema = z.object({
  account: z
    .object({
      name: z.string(),
      githubLogin: z.string().nullable(),
      handle: z.string().nullable(),
    })
    .nullable(),
});

export function useHomeOwnerFirstName(): {
  firstName: string | null;
  isSettled: boolean;
} {
  const query = useQuery({
    queryKey: HOME_OWNER_QUERY_KEY,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: ACCOUNT_PLUGIN_ID,
        method: ACCOUNT_STATUS_METHOD,
        input: null,
        outputSchema: accountStatusSchema,
        signal,
      }),
    staleTime: HOME_OWNER_STALE_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const account = query.data?.account;

  return {
    firstName:
      account === undefined || account === null
        ? null
        : ownerFirstName(account),
    isSettled: !query.isPending,
  };
}

export function useCurrentHour(): number {
  const [hour, setHour] = useState(() => new Date().getHours());

  useEffect(() => {
    const interval = window.setInterval(() => {
      setHour(new Date().getHours());
    }, HOUR_CHECK_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, []);

  return hour;
}
