import { z } from "zod";
import type {
  PluginApi,
  BotSourceScope,
  BotSourceEvidence,
} from "@omnyo/plugin-sdk";
import { isDeepStrictEqual } from "node:util";
import { type Db, getAutomation, getRunningAutomationRun } from "./data.js";
import {
  type Binding,
  type LiveConnectors,
  routeFor,
} from "./connector-issuers.js";
import { owner, eligibleRoute } from "./bot-connector-access.js";
import { connectorRoute, sourceEvent } from "./bot-connector-contract.js";
import { digest } from "./bot-connector-intake.js";
import { claimAgain, readRule, type Slot } from "./bot-schedule-store.js";
import { webhookDefinition, webhookSetup } from "./bot-webhook-contract.js";
import {
  webhookDefinitionDigest,
  webhookKeySpace,
  type WebhookBinding,
} from "./bot-webhook-rules.js";
import { signingKeys, signingKey } from "./bot-webhook-signature.js";
import type { WebhookAuthority, registerBotWebhooks } from "./bot-webhooks.js";

function changed(): never {
  throw new Error("Review the current webhook and its private automation.");
}

function target(db: Db, scope: BotSourceScope) {
  const config = scope.connector;

  if (
    !config?.details.definition ||
    config.actors.length !== 1 ||
    config.events.length !== 1 ||
    scope.operation !== "webhook.events.receive" ||
    scope.audience !== "private" ||
    !scope.unattended ||
    config.installationId !== config.connectionId ||
    scope.accountId !== config.actors[0] ||
    scope.organizationId !== scope.projectId ||
    !scope.rule ||
    !/^[-A-Za-z0-9_]{1,64}$/u.test(config.credentialKey)
  )
    return;
  let definition;

  try {
    definition = webhookDefinition.parse(JSON.parse(config.details.definition));
  } catch {
    return;
  }

  const action = definition.action;

  if (
    definition.hookId !== scope.resourceId ||
    definition.eventType !== config.events[0] ||
    action.kind !== "automation"
  )
    return;
  const job = getAutomation(db, action.id);

  if (
    !job?.enabled ||
    job.projectId !== scope.projectId ||
    job.triggerType !== "schedule" ||
    job.runMode !== "agent"
  )
    return;
  const current = readRule(db, action.id);

  if (!current || current.phase !== "active") return;
  const { review } = current;
  const a = review.access;

  if (
    review.mode !== "agent" ||
    review.draft.source.kind !== "job" ||
    review.draft.source.automationId !== action.id ||
    review.trigger.triggerType !== "schedule" ||
    review.revision !== config.details.version ||
    a.ownerId !== scope.principalId ||
    a.workspaceId !== scope.workspaceId ||
    a.target.projectId !== scope.projectId ||
    a.target.assignmentId !== scope.assignmentId ||
    a.target.generation !== scope.generation ||
    a.assignmentRevision !== scope.assignmentRevision ||
    a.audience !== scope.audience ||
    a.botId !== scope.profileId ||
    a.hostId !== scope.hostId ||
    a.ruleRevision !== action.revision
  )
    return;

  const revision = digest([
    scope.workspaceId,
    scope.projectId,
    scope.assignmentId,
    scope.generation,
    config.connectionId,
    scope.accountId,
    config.credentialKey,
    definition,
    review.revision,
  ]);

  return { definition, config, review, job, revision };
}

function previous(db: Db, keySpace: string) {
  const row = db
    .prepare<[string], { signing: string }>(
      "SELECT signing FROM bot_webhook_rules WHERE key_space=?",
    )
    .get(keySpace);

  return row ? signingKeys.parse(JSON.parse(row.signing)) : null;
}

function readKey(api: PluginApi, alias: string, version: number) {
  return api.experimental_secrets
    .get("webhooks/" + alias + "/" + version)
    .then(signingKey);
}

export async function webhookEvidence(
  api: PluginApi,
  db: Db,
  scope: BotSourceScope,
): Promise<BotSourceEvidence> {
  const t = target(db, scope);

  if (!t) return { kind: "denied" };

  const space = webhookKeySpace({
    connectionId: t.config.connectionId,
    route: {
      ...scope,
      connectionRevision: t.revision,
      intake: { resourceId: scope.resourceId },
    },
  });

  const version = previous(db, space)?.version ?? 1;

  if (!(await readKey(api, t.config.credentialKey, version)))
    return { kind: "disconnected" };

  if (target(db, scope)?.revision !== t.revision)
    return { kind: "unavailable" };
  const validatedAt = Date.now();

  return {
    kind: "connected",
    accountId: scope.accountId,
    resourceId: scope.resourceId,
    organizationId: scope.organizationId,
    accountLabel: scope.accountId,
    resourceLabel: t.job.name,
    operations: [scope.operation],
    connectionRevision: t.revision,
    validatedAt,
    validUntil: validatedAt + 60000,
  };
}

type Owners = Pick<
  WebhookAuthority,
  "reviewed" | "canInspect" | "reserveAction" | "credentialSlot"
>;

export const webhookActionMigration = `
CREATE TABLE bot_webhook_runs(
 run_id TEXT PRIMARY KEY REFERENCES bot_schedule_runs(run_id),
 request TEXT NOT NULL UNIQUE REFERENCES bot_connector_requests(request),
 evidence TEXT
);
CREATE TRIGGER bot_webhook_pause AFTER UPDATE OF state ON bot_connector_enabled
 WHEN new.state='paused'
 BEGIN UPDATE bot_connector_requests SET phase='stopped' WHERE phase='staged' AND json_extract(route,'$.intake.id')=new.grant_id AND json_extract(route,'$.intake.operation')='webhook.events.receive'; END;
CREATE TRIGGER bot_webhook_finished AFTER UPDATE OF phase ON bot_schedule_runs
 WHEN new.phase IN ('skipped','failed','unmet','succeeded','silent')
 BEGIN UPDATE bot_webhook_runs SET evidence=NULL WHERE run_id=new.run_id; END;`;

export function webhookOwners(api: PluginApi, db: Db, live: LiveConnectors) {
  const fields = api.settings.define({
    pendingWebhookName: {
      type: "string",
      label: "Webhook credential name",
      description:
        "Use the name from Bots, then return to the access review to move the protected key.",
      experimental_schema: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    },
    pendingWebhookSigning: {
      type: "string",
      label: "Pending webhook signing key",
      description:
        "Use a Standard Webhooks signing key for the first version or the next rotation.",
      secret: true,
    },
  });

  let moving = false;

  async function move(alias: string, version: number, current: () => boolean) {
    if (moving || !current()) return changed();
    moving = true;

    try {
      const draft = await fields.get();
      const value = draft.pendingWebhookSigning;
      const path = "webhooks/" + alias + "/" + version;
      const existing = await api.experimental_secrets.get(path);

      if (
        draft.pendingWebhookName !== alias ||
        !value ||
        !signingKey(value) ||
        (existing !== undefined && existing !== value) ||
        !current()
      )
        return changed();
      await api.experimental_secrets.set(path, value);
      const still = await fields.get();

      if (
        still.pendingWebhookName !== alias ||
        still.pendingWebhookSigning !== value ||
        !current()
      )
        return changed();
      await fields.experimental_set({
        pendingWebhookName: null,
        pendingWebhookSigning: null,
      });
    } finally {
      moving = false;
    }
  }

  live.bind("webhook", (alias, _transport, current) => move(alias, 1, current));

  function selected(hookId: string) {
    const all = live.list("webhook.events.receive");
    const rows = all.filter((b) => b.scope.resourceId === hookId);

    if (rows.length !== 1) return;
    const b = rows[0]!;

    if (
      all.some(
        (other) =>
          other !== b &&
          (other.config.credentialKey === b.config.credentialKey ||
            other.config.connectionId === b.config.connectionId),
      )
    )
      return;
    const t = target(db, b.scope);

    if (
      !t ||
      b.grant.connectionRevision !== t.revision ||
      b.roleRevision !== t.review.access.roleRevision
    )
      return;

    const link = {
      route: routeFor(b, b.config.actors[0]!),
      connectionId: b.config.connectionId,
      status: "ready" as const,
      definitionDigest: webhookDefinitionDigest(t.definition),
    };

    return { b, t, link };
  }

  live.register("webhook", (b: Binding, e) => {
    const current = selected(e.conversation);

    if (
      !current ||
      current.b.grant.id !== b.grant.id ||
      e.workspaceId !== b.scope.workspaceId ||
      !b.grant.expiresAt ||
      e.expiresAt !== b.grant.expiresAt ||
      e.revision !== "v" + current.t.definition.version
    )
      return null;

    return {
      status: "ready",
      validUntil: b.grant.expiresAt,
      route: current.link.route,
      installationId: b.config.installationId,
      connectionId: b.config.connectionId,
      workspaceId: b.scope.workspaceId,
      conversation: e.conversation,
      objectRevision: e.revision,
      actors: b.config.actors,
      kinds: b.config.events,
      execution: "read-only",
      destination: null,
    };
  });

  function binding(r: WebhookBinding) {
    const current = selected(r.definition.hookId);

    if (
      !current ||
      !isDeepStrictEqual(current.link.route, r.route) ||
      !isDeepStrictEqual(current.t.definition, r.definition)
    )
      return changed();

    return current;
  }

  const owners: Owners = {
    reviewed: (id) => selected(id)?.link ?? null,
    canInspect(r, ctx) {
      return (
        owner(ctx, Date.now(), true) === r.route.principalId &&
        ctx.experimental_humanActionContext?.ownerKey === r.route.workspaceId &&
        !!binding(r)
      );
    },
    credentialSlot: (r) => binding(r).b.config.credentialKey,
    reserveAction(a, { target: action, inputs }) {
      const row = selected(a.source.conversation);

      if (
        !row ||
        !isDeepStrictEqual(row.link.route, a.route) ||
        !isDeepStrictEqual(row.t.definition.action, action) ||
        !db.inTransaction
      )
        return changed();
      const now = Date.now();
      const { review, job } = row.t;

      const evidence = JSON.stringify({
        kind: "webhook",
        eventType: a.source.kind,
        inputs,
      });

      if (
        evidence.length > 16384 ||
        getRunningAutomationRun(db, action.id) ||
        (job.nextRunAt ?? 0) <= now
      )
        return changed();

      const id = live.reserve(a, "Private automation · " + job.name);

      const run = claimAgain(
        db,
        action.id,
        review,
        "webhook:" + id,
        false,
        now,
      );

      db.prepare("INSERT INTO bot_webhook_runs VALUES(?,?,?)").run(
        run.id,
        id,
        evidence,
      );

      return id;
    },
  };

  function configure(hooks: ReturnType<typeof registerBotWebhooks>) {
    api.rpc.register(
      webhookSetup,
      {
        async bot_webhook_configure(input, ctx) {
          const principal = owner(ctx, Date.now(), true);
          const { hookId, grantId, version, overlapUntil } = input;
          const row = selected(hookId);

          if (
            !row ||
            row.b.grant.id !== grantId ||
            row.link.route.principalId !== principal ||
            row.link.route.workspaceId !==
              ctx.experimental_humanActionContext?.ownerKey
          )
            return changed();

          const key = webhookKeySpace(row.link);
          const old = previous(db, key);

          if (
            (old?.version ?? 0) + 1 !== version ||
            (!old && overlapUntil !== null)
          )
            return changed();

          if (!(await readKey(api, row.b.config.credentialKey, version))) {
            await move(
              row.b.config.credentialKey,
              version,
              () =>
                owner(ctx, Date.now(), true) === principal &&
                selected(hookId)?.b.grant.id === grantId &&
                isDeepStrictEqual(old, previous(db, key)),
            );
          }

          if (!isDeepStrictEqual(old, previous(db, key))) return changed();

          const prior =
            old && overlapUntil !== null
              ? { version: old.version, until: overlapUntil }
              : null;

          const { connectionId, route, status } = row.link;
          hooks.configure(
            {
              route,
              connectionId,
              status,
              definition: row.t.definition,
              signing: { version, prior },
            },
            ctx,
          );

          return { version };
        },
      },
      { experimental_discoverable: false },
    );
  }

  return { owners, configure };
}

export function webhookInput(
  api: PluginApi,
  db: Db,
  access: LiveConnectors | undefined,
  slot: Slot,
) {
  const row = db
    .prepare<
      [string],
      {
        occurrence: string;
        request: string | null;
        source: string | null;
        route: string | null;
        evidence: string | null;
        scope: string | null;
      }
    >(`
 SELECT s.occurrence,r.request,r.route,e.source,w.evidence,i.scope FROM bot_schedule_runs s
 LEFT JOIN bot_webhook_runs w ON w.run_id=s.run_id
 LEFT JOIN bot_connector_requests r ON r.request=w.request AND r.phase='admitted'
 LEFT JOIN bot_connector_events e ON e.receipt=r.receipt
 LEFT JOIN bot_webhook_inputs i ON i.receipt=r.receipt
 WHERE s.run_id=?`)
    .get(slot.id);

  if (!row) return changed();

  if (
    !row.request ||
    row.occurrence !== "again:webhook:" + row.request ||
    !access ||
    !row.source ||
    !row.route ||
    !row.evidence ||
    !row.scope
  )
    return changed();
  const event = sourceEvent.parse(JSON.parse(row.source));
  const route = connectorRoute.parse(JSON.parse(row.route));

  const binding = access
    .list("webhook.events.receive")
    .find((b) => b.grant.id === route.intake.id);

  if (!binding) return changed();
  const current = target(db, binding.scope);
  const body = JSON.parse(row.evidence);

  if (
    !current ||
    current.job.id !== slot.automationId ||
    current.review.revision !== slot.review.revision ||
    !eligibleRoute(access.access, event, Date.now(), route) ||
    !isDeepStrictEqual(route, routeFor(binding, event.actorId)) ||
    body.kind !== "webhook" ||
    body.eventType !== event.kind ||
    digest([row.scope, body.inputs]) !== event.digest ||
    digest([event.connectionId, current.definition, route]) !== row.scope
  )
    return changed();

  const space = webhookKeySpace({ connectionId: event.connectionId, route });

  const evidence = JSON.stringify({
    kind: "webhook",
    eventType: event.kind,
    inputs: body.inputs,
  });

  return {
    evidence,
    async available() {
      const keys = previous(db, space);

      if (!keys) return false;

      const available = !!(await readKey(
        api,
        current.config.credentialKey,
        keys.version,
      ));

      return available && isDeepStrictEqual(keys, previous(db, space));
    },
  };
}
