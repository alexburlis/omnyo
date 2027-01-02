import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import type { Host } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { sdk } from "@/lib/sdk";
import { AntigravityAccountDialog } from "./AntigravityAccountDialog";
import { overflowDestinations } from "./antigravity-overflow";

export function OverflowAntigravitySetup({
  ownerId,
  hosts,
}: {
  ownerId: string;
  hosts: readonly Host[];
}) {
  const routes = useQuery({
    queryKey: ["overflow-antigravity", ownerId],
    queryFn: ({ signal }) => overflowDestinations(signal),
    retry: false,
    gcTime: 0,
  });

  const targets = hosts.filter(
    (host) =>
      routes.data?.includes(host.id) &&
      host.sharing?.audience === "personal" &&
      host.executionEnabled &&
      host.type === "persistent",
  );

  const available = targets.filter(
    (host) =>
      host.status === "connected" &&
      host.availability === "available" &&
      host.lifecycle.phase === "active",
  );

  const providerId = "acp-antigravity";

  const statuses = useQueries({
    queries: available.map((host) => ({
      queryKey: ["overflow-sign-in", ownerId, host.id],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const usage = (
          await sdk.system.usageLimits({
            providerId,
            hostId: host.id,
            signal,
            refresh: true,
          })
        )[providerId];

        if (
          usage?.status === "ok" ||
          (usage?.status === "error" && usage.signedIn === true)
        )
          return "ready";

        if (usage?.status === "unauthenticated" || usage?.status === "expired")
          return "needs-login";

        return "unavailable";
      },
      retry: false,
      staleTime: 60_000,
      gcTime: 0,
    })),
  });

  if (routes.isError || !targets.length) return null;
  const checking = statuses.some((result) => result.isPending);

  const ready = statuses.filter(
    (result) => result.isSuccess && result.data === "ready",
  ).length;

  const missing = available.filter(
    (_, index) =>
      statuses[index]?.isSuccess && statuses[index]?.data === "needs-login",
  );

  const unavailable = targets.filter((host) => {
    const index = available.indexOf(host);

    return (
      index < 0 ||
      statuses[index]?.isError ||
      statuses[index]?.data === "unavailable"
    );
  });

  return (
    <Card
      variant="flat"
      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-xs"
    >
      <div className="min-w-0 space-y-1">
        <div className="font-medium">Antigravity on overflow machines</div>
        <p className="text-muted-foreground">
          {checking
            ? "Checking sign-ins…"
            : ready + " of " + targets.length + " signed in"}
        </p>
        {unavailable.length ? (
          <p className="break-words text-muted-foreground">
            Unavailable · {unavailable.map((host) => host.name).join(", ")}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" asChild>
          <Link
            to={getPluginConfigurationRoutePath({ pluginId: "account-pool" })}
          >
            Manage accounts
          </Link>
        </Button>
        {!checking && missing.length ? (
          <AntigravityAccountDialog
            machines={missing}
            overflowOnly
            trigger={
              <Button size="sm" variant="outline">
                Sign in to Antigravity
              </Button>
            }
            onOpenChange={(open) => {
              if (!open) for (const result of statuses) void result.refetch();
            }}
          />
        ) : null}
      </div>
    </Card>
  );
}
