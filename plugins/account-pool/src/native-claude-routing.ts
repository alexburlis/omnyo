import { requirePoolOwner } from "./access.js";
import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import type { ProviderUsage } from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";

const READINGS_MAX_AGE_MS = 60_000;

const READINGS_CONCURRENCY = 3;

const method = "experimental_nativeClaudeRouting.v1.select";

const contract = defineRpcContract({
  [method]: {
    input: z.object({
      hostId: z.string().min(1),
      profileIds: z.array(z.uuid()).nonempty(),
    }),
    output: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("selected"), profileId: z.uuid() }),
      z.object({ kind: z.literal("exhausted") }),
      z.object({ kind: z.literal("usage-unavailable") }),
    ]),
  },
});

type RoutingDecision = z.output<(typeof contract)[typeof method]["output"]>;

type UsageReading = Extract<ProviderUsage, { status: "ok" }> | null;

function capacity(
  usage: UsageReading,
  threshold: number,
  now: number,
): "available" | "exhausted" | "unknown" {
  if (usage === null) return "unknown";

  const exhausted = usage.windows.some(
    ({ usedPercent, resetsAt }) =>
      usedPercent >= threshold * 100 &&
      !(resetsAt !== null && Date.parse(resetsAt) <= now),
  );

  return exhausted ? "exhausted" : "available";
}

export function registerNativeClaudeRouting(
  api: PluginApi,
  threshold: () => number,
  now: () => number,
): void {
  const readings = new Map<
    string,
    { expiresAt: number; usage: Promise<UsageReading> }
  >();

  async function read(hostId: string, profileId: string) {
    const key = `${hostId}:${profileId}`;
    const cached = readings.get(key);

    if (cached !== undefined && cached.expiresAt > now()) return cached.usage;

    const usage = api.sdk.providers.claudeProfiles
      .usage({ hostId, profileId })
      .then(
        ({ usage }) =>
          usage.status === "ok" && usage.windows.length > 0 ? usage : null,
        () => null,
      );

    readings.set(key, { usage, expiresAt: now() + READINGS_MAX_AGE_MS });

    const result = await usage;

    if (result === null && readings.get(key)?.usage === usage)
      readings.delete(key);

    return result;
  }

  api.rpc.register(contract, {
    [method]: async (
      { hostId, profileIds },
      context,
    ): Promise<RoutingDecision> => {
      requirePoolOwner(context);

      if (context.experimental_caller.kind !== "client")
        throw new Error("Native Claude routing caller is not authorized");
      const listing = await api.sdk.providers.claudeProfiles.list({ hostId });

      if (
        !listing.supported ||
        profileIds.some(
          (id) =>
            !listing.profiles.some(
              (profile) =>
                profile.id === id &&
                profile.status === "ready" &&
                profile.disabledAt === undefined,
            ),
        )
      )
        throw new Error("A selected Claude profile is not eligible.");
      const time = now();
      const switchThreshold = threshold();

      for (const [key, reading] of readings)
        if (reading.expiresAt <= time) readings.delete(key);

      let hasUnknownUsage = false;

      for (
        let offset = 0;
        offset < profileIds.length;
        offset += READINGS_CONCURRENCY
      ) {
        const batch = profileIds.slice(offset, offset + READINGS_CONCURRENCY);

        const observations = await Promise.all(
          batch.map(async (profileId) => ({
            profileId,
            capacity: capacity(
              await read(hostId, profileId),
              switchThreshold,
              now(),
            ),
          })),
        );

        const available = observations.find(
          ({ capacity }) => capacity === "available",
        );

        if (available !== undefined)
          return { kind: "selected", profileId: available.profileId };

        hasUnknownUsage ||= observations.some(
          ({ capacity }) => capacity === "unknown",
        );
      }

      return { kind: hasUnknownUsage ? "usage-unavailable" : "exhausted" };
    },
  });
}
