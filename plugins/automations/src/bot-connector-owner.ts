import { isDeepStrictEqual } from "node:util";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type { createBotAccess } from "./bot-access.js";
import type { Evidence, Policy } from "./bot-event-contract.js";
import { sameConnectorRule } from "./bot-connector-policy.js";
import {
  connectorRoute,
  sourceEvent,
  type SourceEvent,
  type ConnectorRoute,
} from "./bot-connector-contract.js";
import {
  createConnectorIntake,
  digest,
  type ConnectorIntake,
} from "./bot-connector-intake.js";
import { granted } from "./bot-connector-access.js";

export const connectorEventMigration = `
CREATE TABLE bot_connector_admissions (
 event_receipt TEXT PRIMARY KEY REFERENCES bot_event_receipts(receipt),
 request TEXT NOT NULL UNIQUE REFERENCES bot_connector_requests(request)
);`;

export type PrivateEvent = {
  policy: Policy;
  revision: number;
  receipt: string;
  event: Evidence;
};

export function createConnectorRegistry(
  api: PluginApi,
  db: Db,
  grants: Pick<ReturnType<typeof createBotAccess>, "connectorGrant">,
  now = Date.now,
) {
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });

  const ready = () =>
    !closed && db.open && api.experimental_connectorReady?.() === true;

  function select({ policy: p, revision }: PrivateEvent) {
    if (p.filter.kind !== "github") return [];

    return db
      .prepare<
        [string, string, string, string, number, string, number],
        { id: string; state: string; issuedAt: number }
      >(`
   SELECT g.id,g.state,g.issued_at AS issuedAt FROM bot_grants g JOIN bot_access_drafts d
   ON (d.principal,d.operation,d.revision)=(g.principal,g.operation,g.draft_revision)
   WHERE g.principal=? AND g.issuer='workspace-github'
   AND json_extract(d.request,'$.scope.operation')='github.events.receive'
   AND json_extract(d.request,'$.scope.workspaceId')=?
   AND json_extract(d.request,'$.projectId')=?
   AND json_extract(d.request,'$.scope.assignmentId')=?
   AND json_extract(d.request,'$.scope.generation')=?
   AND json_extract(d.request,'$.scope.rule.id')=?
   AND json_extract(d.request,'$.scope.rule.revision')=?
  `)
      .all(
        p.principal,
        p.workspaceId,
        p.projectId,
        p.assignmentId,
        p.generation,
        p.triggerId,
        revision,
      );
  }

  function binding(input: PrivateEvent, id: string) {
    if (!ready()) return;
    const { policy: p, event: e, revision } = input;
    const current = grants.connectorGrant(id);

    if (
      !current ||
      p.filter.kind !== "github" ||
      e.kind !== "github" ||
      p.level !== "investigate" ||
      p.edit ||
      !p.allowance ||
      p.wait ||
      p.condition ||
      current.roleRevision !== p.roleRevision ||
      current.grant.connectionRevision !== e.accountRevision ||
      !sameConnectorRule(p, current.scope, revision)
    )
      return;
    const { grant, scope } = current;

    if (
      scope.operation !== "github.events.receive" ||
      !scope.rule ||
      !grant.expiresAt
    )
      return;

    const source = sourceEvent.parse({
      connector: "github",
      installationId: scope.accountId,
      workspaceId: p.workspaceId,
      connectionId: p.connection,
      eventId: input.receipt,
      objectId: digest([
        p.triggerId,
        p.assignmentId,
        p.generation,
        p.filter.watch.watchId,
        e.provider,
        e.runId,
        e.checkId,
        e.attempt,
      ]),
      kind: "check",
      revision: e.revision,
      actorId: "github:" + e.provider,
      conversation: scope.resourceId,
      reference: p.filter.watch.watchId,
      digest: digest(e),
      expiresAt: Math.min(
        grant.expiresAt,
        p.expiresAt,
        e.occurredAt + p.maxAgeMs,
      ),
    });

    const route = connectorRoute.parse({
      workspaceId: scope.workspaceId,
      profileId: scope.profileId,
      roleRevision: p.roleRevision,
      assignmentId: p.assignmentId,
      assignmentRevision: p.assignmentRevision,
      generation: p.generation,
      projectId: p.projectId,
      principalId: p.principal,
      audience: p.audience,
      actorId: source.actorId,
      organizationId: scope.organizationId,
      accountId: scope.accountId,
      connectionRevision: grant.connectionRevision,
      bindingRevision: digest([p, revision]),
      rule: scope.rule,
      intake: {
        id,
        revision: grant.revision,
        expiresAt: grant.expiresAt,
        operation: scope.operation,
        resourceId: scope.resourceId,
        artifact: grant.artifact,
        contract: grant.contract,
        version: grant.version,
      },
    });

    if (!granted(access, route, route.intake, source, scope.operation, now()))
      return;

    return { route, source };
  }

  type Lease = {
    input: PrivateEvent;
    item: { source: SourceEvent; route: ConnectorRoute };
    write: () => void;
  };

  let issuing: Lease | undefined;

  function activeBinding(source: SourceEvent) {
    if (
      !ready() ||
      !db.inTransaction ||
      !issuing ||
      !isDeepStrictEqual(issuing.item.source, source)
    )
      return;
    const { input, item } = issuing;

    if (!isDeepStrictEqual(binding(input, item.route.intake.id), item)) return;

    return issuing;
  }

  function stored(source: SourceEvent, route: ConnectorRoute) {
    if (
      !ready() ||
      source.connector !== "github" ||
      source.kind !== "check" ||
      source.expiresAt <= now()
    )
      return false;
    const link = lookup(source.eventId);

    if (
      !link ||
      link.phase !== "admitted" ||
      !isDeepStrictEqual(JSON.parse(link.source), source) ||
      !isDeepStrictEqual(JSON.parse(link.route), route)
    )
      return false;
    const live = grants.connectorGrant(route.intake.id);

    return (
      live?.roleRevision === route.roleRevision &&
      granted(
        access,
        route,
        route.intake,
        source,
        "github.events.receive",
        now(),
      )
    );
  }

  const access: ConnectorIntake = {
    liveGrant: (id) => (ready() ? grants.connectorGrant(id)?.grant : undefined),
    canRead: (route, source, ctx) =>
      route.principalId === ctx.experimental_callerUser?.userId &&
      route.workspaceId === ctx.experimental_humanActionContext?.ownerKey &&
      stored(source, route),
    resolve(source, route) {
      const current = activeBinding(source);

      if (
        !isDeepStrictEqual(current?.item.route, route) &&
        !stored(source, route)
      )
        return [];

      return [
        {
          status: "ready",
          validUntil: source.expiresAt,
          route,
          installationId: source.installationId,
          connectionId: source.connectionId,
          workspaceId: source.workspaceId,
          actors: [source.actorId],
          kinds: [source.kind],
          conversation: source.conversation,
          objectRevision: source.revision,
          execution: "read-only",
          destination: null,
        },
      ];
    },
    verifiedInstallation(source) {
      const live = activeBinding(source);

      return live ? { routes: [live.item.route], selection: "unique" } : null;
    },
    reserveRequest({ source, route, requestId }) {
      const live = activeBinding(source);

      if (!live || !isDeepStrictEqual(live.item.route, route))
        throw new Error("Connector access changed.");
      issuing = undefined;
      live.write();
      db.prepare(
        "INSERT INTO bot_connector_admissions(event_receipt,request) VALUES(?,?)",
      ).run(live.input.receipt, requestId);
    },
    stopRequest(id) {
      db.prepare(
        "UPDATE bot_connector_requests SET phase='stopped' WHERE request=? AND phase='admitted'",
      ).run(id);
    },
  };

  const intake = createConnectorIntake(db, access, ready, now);

  function reserve(input: PrivateEvent, write: () => void) {
    const rows = select(input);

    if (!rows.length) {
      write();

      return;
    }

    const active = rows.filter((r) => r.state === "active");
    const grant = active.length === 1 ? active[0] : undefined;

    if (grant && input.event.occurredAt <= grant.issuedAt) return;
    const item = grant && binding(input, grant.id);

    if (!item || !db.inTransaction || issuing)
      throw new Error("Review connector event access.");
    issuing = { input, item, write };

    try {
      const receipt = intake.stage(item.source);

      const rowsForReceipt = db
        .prepare<[string], { request: string }>(
          "SELECT request FROM bot_connector_requests WHERE receipt=?",
        )
        .all(receipt);

      if (
        rowsForReceipt.length !== 1 ||
        intake.dispatch(rowsForReceipt[0]!.request) !== "admitted" ||
        !current(input)
      )
        throw new Error("Connector reservation unavailable.");
    } finally {
      issuing = undefined;
    }
  }

  function lookup(receipt: string) {
    return db
      .prepare<[string], { source: string; route: string; phase: string }>(
        `SELECT e.source,r.route,r.phase FROM bot_connector_admissions a
       JOIN bot_connector_requests r ON r.request=a.request
       JOIN bot_connector_events e ON e.receipt=r.receipt WHERE a.event_receipt=?`,
      )
      .get(receipt);
  }

  function current(input: PrivateEvent) {
    const rows = select(input);

    const link = lookup(input.receipt);

    if (!link) return !rows.length;

    if (link.phase !== "admitted") return false;
    const active = rows.filter((r) => r.state === "active");
    const grant = active.length === 1 ? active[0] : undefined;

    if (!grant || input.event.occurredAt <= grant.issuedAt) return false;
    const item = binding(input, grant.id);

    return (
      !!item &&
      item.source.expiresAt > now() &&
      isDeepStrictEqual(item, {
        route: connectorRoute.parse(JSON.parse(link.route)),
        source: sourceEvent.parse(JSON.parse(link.source)),
      })
    );
  }

  return { access, reserve, current };
}
