import { isDeepStrictEqual } from "node:util";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "./data.js";
import type { SourceEvent } from "./bot-connector-contract.js";
import {
  createWebhookRules,
  webhookKeySpace,
  webhookRuleMigration,
  type WebhookBinding,
  type WebhookConnection,
} from "./bot-webhook-rules.js";
import {
  eligibleRoute,
  granted,
  owner,
  type ConnectorAccess,
} from "./bot-connector-access.js";
import {
  createConnectorIntake,
  digest,
  type Admission,
  type ConnectorIntake,
} from "./bot-connector-intake.js";
import {
  webhookContract,
  webhookId,
  webhookOutcome,
  webhookPath,
  validateWebhookSample,
  type WebhookInputs,
  type WebhookView,
} from "./bot-webhook-contract.js";
import { verifyWebhook } from "./bot-webhook-signature.js";

export const webhookMigration =
  webhookRuleMigration +
  `
CREATE TABLE bot_webhook_inputs (
  receipt TEXT PRIMARY KEY REFERENCES bot_connector_events(receipt),
  event_key TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  inputs TEXT
);
CREATE INDEX bot_webhook_scope ON bot_webhook_inputs(scope);
CREATE TRIGGER bot_webhook_stop AFTER UPDATE OF phase ON bot_connector_requests
  WHEN new.phase='stopped' AND old.phase='staged'
  BEGIN
    UPDATE bot_webhook_inputs SET inputs=NULL WHERE receipt=new.receipt;
  END;
CREATE TABLE bot_webhook_last (
  scope TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('accepted','rejected','conflict'))
);`;

type WebhookAction = {
  target: WebhookBinding["definition"]["action"];
  inputs: WebhookInputs;
};

export interface WebhookAuthority extends Pick<
  ConnectorIntake,
  "liveGrant" | "resolve" | "stopRequest"
> {
  credentialSlot?(review: WebhookBinding): string;
  reviewed(hookId: string): WebhookConnection | null;
  canInspect(review: WebhookBinding, context: Context): boolean;
  reserveAction(admission: Admission, action: WebhookAction): string;
}

function scopeOf({ connectionId, definition, route }: WebhookBinding) {
  return digest([connectionId, definition, route]);
}

function decode(bytes: Buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return "";
  }
}

function unavailable() {
  return new Response(null, { status: 503, headers: { "retry-after": "30" } });
}

export function registerBotWebhooks(
  api: PluginApi & { readonly experimental_connectorReady?: () => boolean },
  db: Db,
  authority: WebhookAuthority,
  now = Date.now,
  sharedSweep = false,
) {
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });
  const live = () => !closed && api.experimental_connectorReady?.() === true;

  const { reviewed, configure } = createWebhookRules(
    db,
    (id) => (live() ? authority.reviewed(id) : null),
    (review, context) => authority.canInspect(review, context),
    now,
  );

  function current(event: SourceEvent) {
    if (event.connector !== "webhook") return null;
    const review = reviewed(event.conversation);

    if (
      !review ||
      review.status !== "ready" ||
      review.connectionId !== event.connectionId ||
      review.connectionId !== event.installationId ||
      review.route.workspaceId !== event.workspaceId ||
      review.route.actorId !== event.actorId ||
      review.definition.eventType !== event.kind ||
      "v" + review.definition.version !== event.revision
    )
      return null;

    return review;
  }

  const access: ConnectorAccess = {
    resolve(event, route) {
      const review = current(event);

      return review && isDeepStrictEqual(review.route, route)
        ? authority.resolve(event, route)
        : [];
    },
    liveGrant: (id) => authority.liveGrant(id),
    canRead(route, event, context) {
      const review = current(event);

      return (
        !!review &&
        isDeepStrictEqual(review.route, route) &&
        authority.canInspect(review, context)
      );
    },
  };

  function installation(event: SourceEvent) {
    const review = current(event);

    if (!review) return null;
    const eligible = eligibleRoute(access, event, now(), review.route);

    if (!eligible || !isDeepStrictEqual(eligible.route, review.route))
      return null;

    return { selection: "unique" as const, routes: [review.route] };
  }

  const intake = createConnectorIntake(
    db,
    {
      ...access,
      verifiedInstallation: installation,
      stopRequest: (id) => authority.stopRequest(id),
      reserveRequest(admission) {
        const { source, route, receipt } = admission;
        const review = current(source);

        const pending = db
          .prepare<[string, string], { inputs: string | null; scope: string }>(
            "SELECT inputs,scope FROM bot_webhook_inputs WHERE receipt=? AND event_key=?",
          )
          .get(receipt, source.reference);

        if (
          !review ||
          !pending?.inputs ||
          !isDeepStrictEqual(review.route, route) ||
          scopeOf(review) !== pending.scope
        )
          throw new Error("Webhook action changed.");
        const inputs: WebhookInputs = JSON.parse(pending.inputs);

        if (digest([pending.scope, inputs]) !== source.digest)
          throw new Error("Webhook inputs changed.");

        const reservation = authority.reserveAction(admission, {
          target: review.definition.action,
          inputs,
        });

        if (reservation !== admission.requestId)
          throw new Error("Webhook reservation failed.");
        db.prepare(
          "UPDATE bot_webhook_inputs SET inputs=NULL WHERE receipt=?",
        ).run(receipt);
      },
    },
    live,
    now,
  );

  function record(scope: string, outcome: z.infer<typeof webhookOutcome>) {
    db.prepare(`INSERT INTO bot_webhook_last VALUES(?,?,?)
      ON CONFLICT(scope) DO UPDATE SET at=excluded.at,outcome=excluded.outcome`).run(
      scope,
      now(),
      outcome,
    );
  }

  function accept(
    review: WebhookBinding,
    id: string,
    bytes: Buffer,
    validUntil: number,
  ) {
    const { definition, route, connectionId } = review;

    if (
      !live() ||
      now() >= validUntil ||
      !isDeepStrictEqual(reviewed(definition.hookId), review)
    )
      return unavailable();

    const scope = scopeOf(review);
    const key = digest([connectionId, id]);
    const validation = validateWebhookSample(definition, decode(bytes));

    const source: SourceEvent = {
      connector: "webhook",
      connectionId,
      installationId: connectionId,
      workspaceId: route.workspaceId,
      eventId: key,
      objectId: key,
      reference: key,
      kind: definition.eventType,
      revision: "v" + definition.version,
      actorId: route.actorId,
      conversation: definition.hookId,
      expiresAt: route.intake.expiresAt ?? Number.MAX_SAFE_INTEGER,
      digest: digest([scope, validation.ok ? validation.inputs : null]),
    };

    if (!installation(source)) return new Response(null, { status: 404 });

    if (!validation.ok) {
      record(scope, "rejected");

      return new Response(null, { status: 400 });
    }

    const prior = db
      .prepare<[string], { receipt: string; source: string }>(`
      SELECT receipt,source FROM bot_webhook_inputs JOIN bot_connector_events USING(receipt)
      WHERE event_key=?`)
      .get(key);

    if (prior && JSON.parse(prior.source).digest !== source.digest) {
      record(scope, "conflict");

      return new Response(null, { status: 409 });
    }

    const receipt = intake.stage(source);

    if (!prior) {
      db.prepare("INSERT INTO bot_webhook_inputs VALUES(?,?,?,?)").run(
        receipt,
        key,
        scope,
        JSON.stringify(validation.inputs),
      );
      record(scope, "accepted");
    }

    return Response.json({ receipt }, { status: 202 });
  }

  async function receive(request: Request) {
    try {
      const url = new URL(request.url);
      const id = webhookId.safeParse(url.pathname.slice(webhookPath.length));

      if (
        !id.success ||
        url.pathname !== webhookPath + id.data ||
        url.search ||
        request.method !== "POST"
      )
        return new Response(null, { status: 404 });

      if (!live()) return unavailable();
      const review = reviewed(id.data);

      if (!review || review.status !== "ready")
        return new Response(null, { status: 404 });

      const check = await verifyWebhook(
        request,
        authority.credentialSlot
          ? authority.credentialSlot(review)
          : webhookKeySpace(review),
        review.signing,
        api.experimental_secrets,
        now,
      );

      if (check.status === 503) return unavailable();

      if (check.status !== 200)
        return new Response(null, { status: check.status });

      return db
        .transaction(accept)
        .immediate(review, check.id, check.bytes, check.validUntil);
    } catch {
      return unavailable();
    }
  }

  function read({ hookId }: { hookId: string }, context: Context): WebhookView {
    const principal = owner(context, now(), true);
    const review = reviewed(hookId);

    if (
      closed ||
      !review ||
      review.route.principalId !== principal ||
      context.experimental_humanActionContext?.ownerKey !==
        review.route.workspaceId ||
      !authority.canInspect(review, context)
    )
      throw new Error("Review webhook access.");
    const scope = scopeOf(review);

    const last = db
      .prepare<
        [string],
        { at: number; outcome: z.infer<typeof webhookOutcome> }
      >("SELECT at,outcome FROM bot_webhook_last WHERE scope=?")
      .get(scope);

    const count = db
      .prepare<[string], { total: number }>(
        "SELECT count(*) AS total FROM bot_webhook_inputs WHERE scope=?",
      )
      .get(scope)!;

    const needsReview = !granted(
      authority,
      review.route,
      review.route.intake,
      { connector: "webhook" },
      "webhook.events.receive",
      now(),
    );

    return {
      scope,
      definition: review.definition,
      projectId: review.route.projectId,
      principalId: principal,
      actorId: review.route.actorId,
      signingVersion: review.signing.version,
      status:
        review.status === "ready" && needsReview
          ? "reauthorize"
          : review.status,
      last: last ?? null,
      receiptCount: count.total,
    };
  }

  let cursor = 0;

  function drain() {
    if (!live()) return;

    const pending = db
      .prepare<[number], { id: number; request: string }>(`
      SELECT r.rowid AS id, r.request FROM bot_connector_requests r JOIN bot_webhook_inputs USING(receipt)
      WHERE r.phase='staged' AND r.rowid>? ORDER BY r.rowid LIMIT 100`)
      .all(cursor);

    cursor = pending.length === 100 ? pending[99]!.id : 0;

    for (const { request } of pending) {
      try {
        intake.dispatch(request);
      } catch {
        api.log.warn("Webhook action held for reconciliation.");
      }
    }
  }

  api.http.route(
    "POST",
    "/webhooks/:hookId",
    (context) => receive(context.req.raw),
    { auth: "none" },
  );
  api.rpc.register(
    webhookContract,
    { bot_webhook_read: read },
    { experimental_discoverable: false },
  );

  if (!sharedSweep)
    api.background.schedule("webhook-intake", "* * * * *", drain);

  return { read, configure, dispatch: intake.dispatch };
}
