import type { BotSourceAdapter, PluginApi } from "@omnyo/plugin-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import { id } from "./model.js";
import { LinearReader } from "./reader.js";

const metadata = z.strictObject({
  installationId: id,
  connectionId: id,
  credentialKey: id.max(64),
  actors: z.array(id).min(1).max(64),
  events: z
    .array(z.enum(["created", "assigned", "entered", "mentioned"]))
    .min(1)
    .max(4),
  details: z.strictObject({
    clientId: id,
    assigneeId: id,
    transport: z.enum(["poll", "webhook", "both"]),
    webhookId: id.optional(),
    statusIds: z.string().max(512).optional(),
  }),
});

const unavailable = async (): Promise<never> => {
  throw new Error("Linear only accepts verified events.");
};

export function linearSource(api: PluginApi, ready: () => boolean): BotSourceAdapter {
  return {
    contract: "scoped-read-v1",
    async describe(scope) {
      const c = metadata.safeParse(scope.connector);
      const { accountId, organizationId, resourceId } = scope;

      if (
        !ready() ||
        !c.success ||
        !scope.unattended ||
        scope.audience !== "private" ||
        scope.operation !== "linear.events.receive" ||
        !scope.rule ||
        ![accountId, organizationId, resourceId, scope.projectId, scope.assignmentId].every(
          (v) => id.safeParse(v).success,
        )
      )
        return { kind: "denied" };
      const { details, events, actors, credentialKey } = c.data;
      const statuses = details.statusIds?.split(/[\s,]+/u) ?? [];

      if (
        (details.transport !== "poll") !== !!details.webhookId ||
        events.includes("entered") !== statuses.length > 0 ||
        statuses.some((s) => !id.safeParse(s).success) ||
        actors.includes(accountId)
      )
        return { kind: "denied" };

      try {
        const [token, signature] = await Promise.all([
          api.experimental_secrets.get("linear/" + credentialKey + "/read"),
          details.webhookId
            ? api.experimental_secrets.get("linear/" + credentialKey + "/signing")
            : undefined,
        ]);

        if (!token || (details.webhookId && !signature)) return { kind: "disconnected" };

        if (!ready()) return { kind: "unavailable" };

        const reader = new LinearReader(
          {
            organizationId,
            appUserId: accountId,
            teamIds: [resourceId],
            triggers: { created: false, assigned: false, mentioned: false, entered: [] },
          },
          token,
          AbortSignal.timeout(6000),
        );

        const team = await reader.verifyTeam(resourceId);

        if (!team || team.id !== resourceId) return { kind: "denied" };

        if (!ready()) return { kind: "unavailable" };
        const validatedAt = Date.now();

        return {
          kind: "connected",
          accountId,
          organizationId,
          resourceId,
          accountLabel: accountId,
          resourceLabel: team.name,
          operations: [scope.operation],
          connectionRevision: createHash("sha256")
            .update(JSON.stringify([organizationId, accountId, resourceId, c.data]))
            .digest("hex"),
          validatedAt,
          validUntil: validatedAt + 60000,
        };
      } catch {
        return { kind: "unavailable" };
      }
    },
    read: unavailable,
    test: unavailable,
    cancel: unavailable,
    async reconcile() {
      return "unknown";
    },
  };
}
