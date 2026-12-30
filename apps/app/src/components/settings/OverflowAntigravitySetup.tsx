import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import type { Host } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { Card } from "@omnyo/shared-ui/card";
import { AntigravitySignIn } from "@/components/pickers/AntigravitySignIn";
import { sdk } from "@/lib/sdk";

const configuration = z.object({
  overflow: z.object({
    enabled: z.boolean(),
    origins: z
      .array(
        z.object({
          hostId: z.string(),
          enabled: z.boolean(),
          destinationHostIds: z.array(z.string()),
        }),
      )
      .optional(),
  }),
  hosts: z.array(z.object({ id: z.string(), takesOverflow: z.boolean() })),
});

function destinations(config: z.infer<typeof configuration>) {
  const { overflow, hosts } = config;
  const ids = new Set<string>();

  if (!overflow.enabled || !overflow.origins) return [];

  const receivers = new Set(
    hosts.filter((host) => host.takesOverflow).map((host) => host.id),
  );

  for (const origin of overflow.origins) {
    if (!origin.enabled) continue;

    for (const id of origin.destinationHostIds) {
      if (id !== origin.hostId && receivers.has(id)) ids.add(id);
    }
  }

  return [...ids];
}

type Batch = {
  ids: string[];
  ready: string[];
  skipped: string[];
};

export function OverflowAntigravitySetup({
  ownerId,
  hosts,
}: {
  ownerId: string;
  hosts: readonly Host[];
}) {
  const [batch, setBatch] = useState<Batch | null>(null);

  const routes = useQuery({
    queryKey: ["overflow-antigravity", ownerId],
    queryFn: async ({ signal }) =>
      destinations(
        await sdk.plugins.callRpc({
          pluginId: "concurrency-limit",
          method: "getConfiguration",
          input: null,
          outputSchema: configuration,
          signal,
        }),
      ),
    retry: false,
    gcTime: 0,
  });

  if (routes.isError || !routes.data?.length) return null;

  const selected = routes.data;

  const targets = hosts.filter(
    (host) =>
      selected.includes(host.id) &&
      host.sharing?.audience === "personal" &&
      host.executionEnabled &&
      host.type === "persistent",
  );

  if (!targets.length) return null;

  const available = targets.filter(
    (host) =>
      host.status === "connected" &&
      host.availability === "available" &&
      host.lifecycle.phase === "active",
  );

  const unavailable = targets.filter((host) => !available.includes(host));

  const current =
    batch &&
    available.find(
      (host) =>
        batch.ids.includes(host.id) &&
        !batch.ready.includes(host.id) &&
        !batch.skipped.includes(host.id),
    );

  function advance(result: "ready" | "skipped") {
    if (!current || !batch) return;
    setBatch({ ...batch, [result]: [...batch[result], current.id] });
  }

  return (
    <Card variant="flat" className="space-y-2 px-3.5 py-3 text-xs">
      <div className="font-medium">Antigravity on overflow machines</div>
      {current ? (
        <div className="space-y-2">
          <p aria-live="polite">
            {batch.ready.length + batch.skipped.length + 1} of{" "}
            {batch.ids.length}
          </p>
          <AntigravitySignIn
            key={current.id}
            hostId={current.id}
            hostName={current.name}
            autoStart
            onSuccess={() => advance("ready")}
            onStartUnavailable={() => advance("skipped")}
            onCancel={() => setBatch(null)}
          />
          <Button size="xs" variant="ghost" onClick={() => advance("skipped")}>
            Skip this machine
          </Button>
        </div>
      ) : (
        <>
          {batch ? <p role="status">{batch.ready.length} signed in</p> : null}
          {batch?.skipped.length ? (
            <p>
              Skipped ·{" "}
              {targets
                .filter((host) => batch.skipped.includes(host.id))
                .map((host) => host.name)
                .join(", ")}
              . Check the CLI and retry when available.
            </p>
          ) : null}
          {available.length ? (
            <>
              <p className="text-muted-foreground">
                Check {available.map((host) => host.name).join(", ")}. Approve
                Google once for each signed-out machine.
              </p>
              <Button
                size="xs"
                variant="secondary"
                disabled={routes.isFetching}
                onClick={async () => {
                  const fresh = await routes.refetch();

                  if (fresh.isSuccess)
                    setBatch({
                      ids: available
                        .filter((host) => fresh.data.includes(host.id))
                        .map((host) => host.id),
                      ready: [],
                      skipped: [],
                    });
                }}
              >
                {batch ? "Check again" : "Set up Antigravity"}
              </Button>
            </>
          ) : null}
        </>
      )}
      {unavailable.length ? (
        <p className="text-muted-foreground">
          Unavailable · {unavailable.map((host) => host.name).join(", ")}
        </p>
      ) : null}
    </Card>
  );
}
