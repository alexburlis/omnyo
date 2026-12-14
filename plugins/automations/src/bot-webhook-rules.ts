import { isDeepStrictEqual } from "node:util";
import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import { owner } from "./bot-connector-access.js";
import { connectorId, connectorRoute } from "./bot-connector-contract.js";
import { digest } from "./bot-connector-intake.js";
import { signingKeys } from "./bot-webhook-signature.js";
import {
  webhookDefinition,
  webhookStatus,
  type WebhookDefinition,
} from "./bot-webhook-contract.js";

export const webhookRuleMigration = `
CREATE TABLE bot_webhook_rules (
  key_space TEXT PRIMARY KEY,
  definition TEXT NOT NULL,
  signing TEXT NOT NULL
);`;

const connection = z.strictObject({
  connectionId: connectorId,
  status: webhookStatus,
  route: connectorRoute,
});

const binding = connection
  .extend({
    definition: webhookDefinition,
    signing: signingKeys,
  })
  .refine(
    ({ route, definition }) =>
      route.intake.operation === "webhook.events.receive" &&
      route.intake.resourceId === definition.hookId,
  );

export type WebhookBinding = z.infer<typeof binding>;

export type WebhookConnection = z.infer<typeof connection> & {
  definitionDigest: string;
};

export function webhookDefinitionDigest(definition: WebhookDefinition) {
  return digest(webhookDefinition.parse(definition));
}

export function webhookKeySpace({
  connectionId,
  route,
}: {
  connectionId: string;
  route: Pick<
    WebhookBinding["route"],
    | "workspaceId"
    | "projectId"
    | "assignmentId"
    | "generation"
    | "connectionRevision"
  > & { intake: { resourceId: string } };
}) {
  return digest([
    route.workspaceId,
    route.projectId,
    route.assignmentId,
    route.generation,
    route.connectionRevision,
    connectionId,
    route.intake.resourceId,
  ]);
}

export function createWebhookRules(
  db: Db,
  resolve: (hookId: string) => WebhookConnection | null,
  canInspect: (review: WebhookBinding, context: Context) => boolean,
  now: () => number,
) {
  function get(key: string) {
    return db
      .prepare<[string], { definition: string; signing: string }>(
        "SELECT definition,signing FROM bot_webhook_rules WHERE key_space=?",
      )
      .get(key);
  }

  function reviewed(hookId: string) {
    const link = resolve(hookId);

    if (!link) return null;
    const row = get(webhookKeySpace(link));

    if (!row) return null;

    const result = binding.parse({
      connectionId: link.connectionId,
      status: link.status,
      route: link.route,
      definition: JSON.parse(row.definition),
      signing: JSON.parse(row.signing),
    });

    if (
      result.definition.hookId !== hookId ||
      digest(result.definition) !== link.definitionDigest
    )
      return null;

    return result;
  }

  function configure(input: WebhookBinding, context: Context) {
    db.transaction(() => {
      const at = now();
      const principal = owner(context, at, true);
      const review = binding.parse(input);
      const { definition, signing, route, connectionId, status } = review;
      const link = resolve(definition.hookId);

      if (
        !link ||
        principal !== route.principalId ||
        context.experimental_humanActionContext?.ownerKey !==
          route.workspaceId ||
        !isDeepStrictEqual(link.route, route) ||
        link.connectionId !== connectionId ||
        link.status !== status ||
        !["ready", "paused"].includes(status) ||
        link.definitionDigest !== digest(definition) ||
        !canInspect(review, context)
      )
        throw new Error("Review the current webhook first.");

      const key = webhookKeySpace(review);
      const previous = get(key);

      const active = previous
        ? signingKeys.parse(JSON.parse(previous.signing))
        : null;

      if (
        active &&
        isDeepStrictEqual(signing, active) &&
        previous?.definition === JSON.stringify(definition)
      )
        return;

      if (
        (!active && (signing.version !== 1 || signing.prior)) ||
        (active &&
          !isDeepStrictEqual(signing, active) &&
          (signing.version !== active.version + 1 ||
            (signing.prior &&
              (signing.prior.version !== active.version ||
                signing.prior.until <= at))))
      )
        throw new Error("Review the current signing version.");
      db.prepare(`INSERT INTO bot_webhook_rules VALUES(?,?,?)
        ON CONFLICT(key_space) DO UPDATE SET definition=excluded.definition,signing=excluded.signing`).run(
        key,
        JSON.stringify(definition),
        JSON.stringify(signing),
      );
    }).immediate();
  }

  return { reviewed, configure };
}
