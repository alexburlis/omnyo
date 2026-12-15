import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  ExperimentalPluginRpcHandlersWithContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  attemptKey,
  connectorContract,
  connectorId,
  replyBody,
  replyCommand,
  replyRecord,
  type Attempt,
  type AttemptKey,
  type ReplyCommand,
  type ReplyRecord,
  type ReplyView,
} from "./bot-connector-contract.js";
import { eligibleRoute, owner } from "./bot-connector-access.js";
import {
  createConnectorIntake,
  digest,
  type ConnectorIntake,
} from "./bot-connector-intake.js";

export type DeliveryEvidence =
  | { outcome: "unknown" | "conflict" }
  | {
      outcome: "delivered" | "known-failure";
      key: AttemptKey;
      receipt: string;
      retryAt?: number;
    };

export interface ConnectorBoundary extends ConnectorIntake {
  withReview?(
    record: ReplyRecord,
    command: ReplyCommand | null,
    review: () => ReplyView | Promise<ReplyView>,
  ): Promise<ReplyView>;
  send?(attempt: Attempt, authorize: () => void): Promise<DeliveryEvidence>;
  reconcile?(attempt: Attempt): Promise<DeliveryEvidence>;
}

function unavailable(): never {
  throw new Error("Reply unavailable. Review current access.");
}

function changed(): never {
  throw new Error("Reply changed. Review the current receipt.");
}

export function createBotConnectors(
  db: Db,
  access: ConnectorBoundary,
  live: () => boolean,
  now = Date.now,
) {
  let closed = false;
  const available = () => !closed && db.open && live();
  const intake = createConnectorIntake(db, access, available, now);

  function get(replyId: string) {
    const row = db
      .prepare<[string], { record: string; request: string }>(
        "SELECT request,record FROM bot_connector_outbox WHERE reply=?",
      )
      .get(replyId);

    if (!row) unavailable();
    const record = replyRecord.parse(JSON.parse(row.record));

    if (record.replyId !== replyId) unavailable();

    return { record, requestId: row.request };
  }

  function store(record: ReplyRecord) {
    record.version++;

    const result = db
      .prepare("UPDATE bot_connector_outbox SET record=? WHERE reply=?")
      .run(JSON.stringify(replyRecord.parse(record)), record.replyId);

    if (result.changes !== 1) unavailable();
  }

  function draft(requestId: string, body: string) {
    if (!available()) unavailable();

    return db
      .transaction(() => {
        const { source, route, phase } = intake.request(requestId);
        const current = eligibleRoute(access, source, now(), route);

        if (
          phase !== "admitted" ||
          !current ||
          !isDeepStrictEqual(current.route, route) ||
          source.connector === "webhook"
        )
          unavailable();

        const existing = db
          .prepare<[string], { reply: string }>(
            "SELECT reply FROM bot_connector_outbox WHERE request=?",
          )
          .get(requestId);

        if (existing) return existing.reply;

        const record = replyRecord.parse({
          replyId: randomUUID(),
          version: 1,
          revision: 1,
          attempts: 0,
          body,
          route,
          source,
          delivery: { phase: "draft" },
        });

        db.prepare("INSERT INTO bot_connector_outbox VALUES(?,?,?)").run(
          requestId,
          record.replyId,
          JSON.stringify(record),
        );

        return record.replyId;
      })
      .immediate();
  }

  function readable(replyId: string, context: Context) {
    if (closed) unavailable();
    const principal = owner(context, now());
    const row = get(replyId);
    const { route, source } = row.record;

    if (
      principal !== route.principalId ||
      context.experimental_humanActionContext?.ownerKey !== route.workspaceId ||
      !access.canRead(route, source, context)
    )
      unavailable();

    return row;
  }

  function preview(
    record: ReplyRecord,
  ): Pick<ReplyView, "review" | "hold" | "retry" | "maySend"> {
    const { route, source, body, replyId, revision, delivery } = record;

    const blocked = (hold: ReplyView["hold"]) => ({
      review: null,
      hold,
      retry: false,
      maySend: false,
    });

    if (delivery.phase === "delivered") return blocked(null);

    if (
      delivery.phase === "cancelled" ||
      ("stopRequested" in delivery && delivery.stopRequested)
    )
      return blocked("stopped");

    if (source.connector !== "slack") return blocked("private");

    if (!available() || !access.send || !access.reconcile)
      return blocked("unavailable");
    const time = now();

    if (source.expiresAt <= time) return blocked("expired");
    const current = eligibleRoute(access, source, time, route);

    if (!current || !isDeepStrictEqual(current.route, route) || !current.send)
      return blocked("access-changed");
    const target = current.send;

    const expiresAt = Math.min(
      source.expiresAt,
      route.intake.expiresAt ?? Infinity,
      target.grant.expiresAt ?? Infinity,
    );

    const review = {
      destination: target,
      expiresAt,
      digest: digest([
        replyId,
        route,
        source,
        revision,
        target,
        body,
        expiresAt,
      ]),
    };

    if (delivery.phase === "sending" || delivery.phase === "uncertain")
      return blocked(null);

    if (delivery.phase === "draft")
      return { review, hold: null, retry: false, maySend: false };

    const intent =
      delivery.phase === "approved" ? delivery.intent : delivery.attempt.intent;

    if (intent.expiresAt <= time) return blocked("expired");

    if (
      intent.digest !== review.digest ||
      intent.body !== body ||
      intent.revision !== revision ||
      !isDeepStrictEqual(intent.destination, target)
    )
      return blocked("access-changed");

    return {
      review,
      hold: null,
      retry: delivery.phase === "known-failure",
      maySend:
        delivery.phase !== "known-failure" || (delivery.retryAt ?? 0) <= time,
    };
  }

  function read(replyId: string, context: Context): ReplyView {
    const { record } = readable(replyId, context);

    return { ...record, ...preview(record) };
  }

  function settle(
    replyId: string,
    evidence: DeliveryEvidence,
    authoritative = false,
  ) {
    if (closed) return;
    db.transaction(() => {
      const { record } = get(replyId);
      const state = record.delivery;

      if (!("attempt" in state) || state.phase === "delivered") return;
      const { attempt, stopRequested } = state;
      const key = "key" in evidence ? attemptKey.safeParse(evidence.key) : null;

      if (
        key?.success &&
        key.data.replyId === replyId &&
        key.data.number < attempt.key.number
      )
        return;
      const matches = key?.success && isDeepStrictEqual(key.data, attempt.key);

      const conflict =
        state.phase === "uncertain" && state.reason === "conflict";

      if (conflict && !authoritative) return;

      const held = {
        phase: "uncertain",
        attempt,
        stopRequested,
        reason: "conflict",
      } as const;

      if (
        !matches ||
        !("receipt" in evidence) ||
        !connectorId.safeParse(evidence.receipt).success
      ) {
        record.delivery =
          evidence.outcome === "unknown" && !conflict
            ? { ...held, reason: "unknown" }
            : held;
      } else if (evidence.outcome === "delivered") {
        record.delivery =
          state.phase === "known-failure" && !authoritative
            ? held
            : {
                phase: "delivered",
                attempt,
                stopRequested,
                confirmedAt: now(),
                receipt: evidence.receipt,
              };
      } else if (evidence.outcome === "known-failure") {
        record.delivery = {
          phase: "known-failure",
          retryAt: evidence.retryAt,
          attempt,
          stopRequested,
          receipt: evidence.receipt,
        };
      } else record.delivery = held;

      if (!isDeepStrictEqual(record.delivery, state)) store(record);
    }).immediate();
  }

  function transition(command: ReplyCommand, context: Context) {
    if (!available()) unavailable();

    return db
      .transaction(() => {
        const { record, requestId } = readable(command.replyId, context);

        if (command.version !== record.version) changed();
        const state = record.delivery;
        const principal = owner(context, now());

        if (state.phase === "delivered" || state.phase === "cancelled")
          changed();

        switch (command.action) {
          case "save": {
            if (record.body === command.body) return;
            record.body = replyBody.parse(command.body);
            record.revision++;

            if (state.phase !== "sending" && state.phase !== "uncertain") {
              if (state.phase === "known-failure" && state.stopRequested)
                changed();
              record.delivery = { phase: "draft" };
            }

            break;
          }

          case "withdraw": {
            if (
              state.phase !== "approved" &&
              (state.phase !== "known-failure" || state.stopRequested)
            )
              changed();
            record.revision++;
            record.delivery = { phase: "draft" };
            break;
          }

          case "stop": {
            if (state.phase === "sending" || state.phase === "uncertain") {
              if (state.stopRequested) return;
              state.stopRequested = true;
            } else record.delivery = { phase: "cancelled" };
            db.prepare(
              "UPDATE bot_connector_requests SET phase='stopped' WHERE request=?",
            ).run(requestId);
            access.stopRequest(requestId);
            break;
          }

          case "check":
            if (state.phase !== "uncertain") changed();

            return { kind: "check", attempt: state.attempt } as const;
          case "approve": {
            const { review } = preview(record);

            if (
              state.phase !== "draft" ||
              !review ||
              (review.destination.slack && record.body.length > 4000) ||
              review.digest !== command.digest
            )
              changed();
            record.delivery = {
              phase: "approved",
              intent: {
                ...review,
                revision: record.revision,
                body: record.body,
                bodyDigest: createHash("sha256")
                  .update(record.body, "utf8")
                  .digest("hex"),
                approvedBy: principal,
              },
            };
            break;
          }

          case "send": {
            if (state.phase !== "approved" && state.phase !== "known-failure")
              changed();

            const intent =
              state.phase === "approved" ? state.intent : state.attempt.intent;

            if (
              intent.digest !== command.digest ||
              !preview(record).maySend ||
              intent.approvedBy !== principal
            )
              changed();

            const attempt: Attempt = {
              key: {
                replyId: record.replyId,
                effect: "slack.reply",
                number: ++record.attempts,
                attemptId: randomUUID(),
                connectionId: record.source.connectionId,
                connectionRevision: record.route.connectionRevision,
                intentDigest: intent.digest,
              },
              intent,
              startedAt: now(),
            };

            record.delivery = {
              phase: "sending",
              attempt,
              stopRequested: false,
            };
            store(record);

            return { kind: "send", attempt } as const;
          }
        }

        store(record);
      })
      .immediate();
  }

  async function change(input: ReplyCommand, context: Context) {
    const command = replyCommand.parse(input);
    const work = transition(command, context);
    const { replyId } = command;

    if (work) {
      const { attempt } = work;
      let authorized = false;

      const authorize = () => {
        if (authorized || !available()) unavailable();
        const { record } = readable(replyId, context);
        const state = record.delivery;

        if (
          state.phase !== "sending" ||
          state.stopRequested ||
          !isDeepStrictEqual(state.attempt, attempt) ||
          !preview({
            ...record,
            delivery: { phase: "approved", intent: attempt.intent },
          }).maySend
        )
          unavailable();
        authorized = true;
      };

      let evidence: DeliveryEvidence;

      try {
        if (work.kind === "check") {
          if (!access.reconcile) unavailable();
          evidence = await access.reconcile(structuredClone(attempt));
        } else {
          if (!access.send) unavailable();
          evidence = await access.send(structuredClone(attempt), authorize);
        }

        if (work.kind === "send" && !authorized)
          evidence = { outcome: "unknown" };
      } catch {
        evidence = { outcome: "unknown" };
      }

      settle(replyId, evidence, work.kind === "check");
    }

    return read(replyId, context);
  }

  const handlers: ExperimentalPluginRpcHandlersWithContext<
    typeof connectorContract
  > = {
    bot_reply_read: ({ replyId }, context) =>
      access.withReview
        ? access.withReview(readable(replyId, context).record, null, () =>
            read(replyId, context),
          )
        : read(replyId, context),
    bot_reply_change: (command, context) =>
      access.withReview
        ? access.withReview(
            readable(command.replyId, context).record,
            command,
            () => change(command, context),
          )
        : change(command, context),
    bot_reply_diagnostics: ({ replyId }, context) => {
      const { record } = readable(replyId, context);

      return {
        correlationId: replyId,
        stage: record.delivery.phase,
        attempts: record.attempts,
      };
    },
  };

  function invalidate(
    connector: string,
    installation: string,
    workspace: string,
    conversation: string,
    reference: string,
    rootId: string,
  ) {
    if (!available()) unavailable();
    db.transaction(() => {
      const rows = db
        .prepare<
          [string, string, string, string, string, string],
          { request: string; phase: string; record: string | null }
        >(
          `SELECT r.request,r.phase,o.record FROM bot_connector_requests r
         JOIN bot_connector_events e USING(receipt)
         LEFT JOIN bot_connector_outbox o USING(request)
         WHERE r.phase!='stopped' AND json_extract(e.source,'$.connector')=?
         AND json_extract(e.source,'$.installationId')=? AND json_extract(e.source,'$.workspaceId')=?
         AND json_extract(e.source,'$.conversation')=?
         AND (json_extract(e.source,'$.reference')=? OR json_extract(e.source,'$.rootId')=?)`,
        )
        .all(
          connector,
          installation,
          workspace,
          conversation,
          reference,
          rootId,
        );

      for (const row of rows) {
        const record = row.record && replyRecord.parse(JSON.parse(row.record));

        if (record && record.delivery.phase === "delivered") continue;
        db.prepare(
          "UPDATE bot_connector_requests SET phase='stopped' WHERE request=?",
        ).run(row.request);

        if (row.phase === "admitted") access.stopRequest(row.request);

        if (!record) continue;

        if (
          record.delivery.phase === "sending" ||
          record.delivery.phase === "uncertain"
        )
          record.delivery.stopRequested = true;
        else record.delivery = { phase: "cancelled" };
        store(record);
      }
    }).immediate();
  }

  function withdraw(grantId: string) {
    if (!available()) unavailable();
    db.transaction(() => {
      const requests = db
        .prepare<[string], { request: string; phase: string }>(
          "SELECT request,phase FROM bot_connector_requests WHERE json_extract(route,'$.intake.id')=? AND phase!='stopped'",
        )
        .all(grantId);

      for (const row of requests) {
        db.prepare(
          "UPDATE bot_connector_requests SET phase='stopped' WHERE request=?",
        ).run(row.request);

        if (row.phase === "admitted") access.stopRequest(row.request);
      }

      const rows = db
        .prepare<[string, string, string], { record: string }>(
          `SELECT record FROM bot_connector_outbox
        WHERE json_extract(record,'$.route.intake.id')=?
        OR json_extract(record,'$.delivery.intent.destination.grant.id')=?
        OR json_extract(record,'$.delivery.attempt.intent.destination.grant.id')=?`,
        )
        .all(grantId, grantId, grantId);

      for (const row of rows) {
        const record = replyRecord.parse(JSON.parse(row.record));
        const state = record.delivery;

        if (state.phase === "delivered" || state.phase === "cancelled")
          continue;

        if (state.phase === "uncertain" || state.phase === "sending") {
          if (state.stopRequested) continue;
          state.stopRequested = true;
        } else if (
          state.phase === "approved" ||
          state.phase === "known-failure"
        ) {
          record.delivery = { phase: "draft" };
          record.revision++;
        } else continue;
        store(record);
      }
    }).immediate();
  }

  function holdInFlight() {
    db.transaction(() => {
      for (const row of db
        .prepare<[], { record: string }>(
          "SELECT record FROM bot_connector_outbox WHERE json_extract(record,'$.delivery.phase')='sending'",
        )
        .all()) {
        const record = replyRecord.parse(JSON.parse(row.record));

        if (record.delivery.phase === "sending") {
          record.delivery = {
            ...record.delivery,
            phase: "uncertain",
            reason: "unknown",
          };
          store(record);
        }
      }
    }).immediate();
  }

  holdInFlight();

  function close() {
    closed = true;
    holdInFlight();
  }

  return {
    stage: intake.stage,
    pending: intake.pending,
    request: intake.request,
    invalidate,
    dispatch: intake.dispatch,
    draft,
    withdraw,
    settle: (replyId: string, evidence: DeliveryEvidence) =>
      settle(replyId, evidence),
    handlers,
    close,
  };
}

export function registerBotConnectors(
  api: PluginApi,
  db: Db,
  boundary: ConnectorBoundary,
  now = Date.now,
) {
  const service = createBotConnectors(
    db,
    boundary,
    () => api.experimental_connectorReady?.() === true,
    now,
  );

  api.onDispose(service.close);
  api.rpc.register(connectorContract, service.handlers, {
    experimental_discoverable: false,
  });

  return service;
}
