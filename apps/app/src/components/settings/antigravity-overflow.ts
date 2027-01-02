import { z } from "zod";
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

export async function overflowDestinations(signal: AbortSignal) {
  return destinations(
    await sdk.plugins.callRpc({
      pluginId: "concurrency-limit",
      method: "getConfiguration",
      input: null,
      outputSchema: configuration,
      signal,
    }),
  );
}
