import type { BotSourceAdapter, PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { SlackApi } from "./slack-api.js";
import { digest } from "./sources.js";

const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u);

const user = z.string().regex(/^[UW][A-Z0-9]+$/u);

const metadata = z.strictObject({
  installationId: key,
  connectionId: key,
  credentialKey: key,
  actors: z.array(user).min(1).max(64),
  events: z.tuple([z.enum(["dm", "mention"])]),
  details: z.strictObject({
    appId: key,
    enterpriseId: key.optional(),
    transport: z.enum(["socket", "http", "overlap"]),
  }),
});

const unavailable = async (): Promise<never> => {
  throw new Error("Slack requires a verified event or reviewed reply.");
};

export function slackSource(api: PluginApi, ready: () => boolean): BotSourceAdapter {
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
        !["slack.events.receive", "slack.replies.send"].includes(scope.operation) ||
        !scope.rule ||
        !key.safeParse(organizationId).success ||
        !user.safeParse(accountId).success ||
        !/^[DCG][A-Z0-9]+$/u.test(resourceId)
      )
        return { kind: "denied" };
      const { details, events, actors, credentialKey, installationId, connectionId } = c.data;
      const direct = events[0] === "dm";

      if (
        direct !== resourceId.startsWith("D") ||
        (direct && actors.length !== 1) ||
        actors.includes(accountId)
      )
        return { kind: "denied" };

      try {
        const get = (kind: string) =>
          api.experimental_secrets.get("slack/" + credentialKey + "/" + kind);

        const [token, signing, socket] = await Promise.all([
          get("bot"),
          details.transport === "socket" ? undefined : get("signing"),
          details.transport === "http" ? undefined : get("socket"),
        ]);

        if (
          !token ||
          (details.transport !== "socket" && !signing) ||
          (details.transport !== "http" && !socket)
        )
          return { kind: "disconnected" };

        if (!ready()) return { kind: "unavailable" };

        const {
          identity,
          target,
          user: sender,
        } = await new SlackApi(token, AbortSignal.timeout(6000)).verifyTarget({
          teamId: organizationId,
          botUserId: accountId,
          enterpriseId: details.enterpriseId ?? null,
          channelId: resourceId,
          senderId: actors[0]!,
          audience: direct ? "dm" : "channel",
        });

        if (!ready()) return { kind: "unavailable" };
        const validatedAt = Date.now();

        return {
          kind: "connected",
          accountId,
          organizationId,
          resourceId,
          accountLabel: identity.team + " · " + identity.user,
          resourceLabel: direct ? sender.name : "#" + target.name,
          operations: [scope.operation],
          connectionRevision: digest(
            organizationId,
            accountId,
            identity.bot_id,
            installationId,
            connectionId,
            credentialKey,
            details.appId,
            details.enterpriseId,
            details.transport,
          ),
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
