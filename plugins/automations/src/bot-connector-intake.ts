import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Db } from "./data.js";
import {
  type ConnectorRoute,
  type SourceEvent,
  connectorRoute,
  sourceEvent,
} from "./bot-connector-contract.js";
import { type ConnectorAccess, eligibleRoute } from "./bot-connector-access.js";

export const connectorMigration = `
CREATE TABLE bot_connector_events (
  receipt TEXT PRIMARY KEY, business_key TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL, received_at INTEGER NOT NULL
);
CREATE TABLE bot_connector_deliveries (
  installation TEXT NOT NULL, event_id TEXT NOT NULL, receipt TEXT NOT NULL REFERENCES bot_connector_events(receipt),
  PRIMARY KEY (installation,event_id)
);
CREATE TABLE bot_connector_requests (
  request TEXT PRIMARY KEY, receipt TEXT NOT NULL REFERENCES bot_connector_events(receipt),
  route TEXT NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('staged','admitted','stopped')),
  UNIQUE(receipt,route)
);
CREATE TABLE bot_connector_outbox (
  request TEXT PRIMARY KEY REFERENCES bot_connector_requests(request),
  reply TEXT NOT NULL UNIQUE, record TEXT NOT NULL
);
`;

export function digest(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

export type Admission = {
  requestId: string;
  receipt: string;
  source: SourceEvent;
  route: ConnectorRoute;
  sessionKey: string;
};

export interface ConnectorIntake extends ConnectorAccess {
  verifiedInstallation(source: SourceEvent): {
    routes: readonly ConnectorRoute[];
    selection: "unique" | "reviewed-list";
  } | null;
  reserveRequest(input: Admission): void;
  stopRequest(requestId: string): void;
}

export function createConnectorIntake(
  db: Db,
  access: ConnectorIntake,
  available: () => boolean,
  now: () => number,
) {
  function stage(input: SourceEvent) {
    if (!db.open || !available()) throw new Error("Intake paused.");
    const source = sourceEvent.parse(input);

    return db
      .transaction(() => {
        const binding = access.verifiedInstallation(source);

        if (
          !binding ||
          !binding.routes.length ||
          (binding.routes.length > 1 && binding.selection !== "reviewed-list")
        )
          throw new Error("No verified connector route.");

        const {
          connector,
          installationId,
          workspaceId,
          eventId,
          objectId,
          kind,
          revision,
        } = source;

        const installation = digest([connector, installationId, workspaceId]);
        const businessKey = digest([installation, objectId, kind, revision]);

        type EventRow = {
          receipt: string;
          source: string;
          business_key: string;
        };

        const prior = db
          .prepare<[string, string], EventRow>(
            `SELECT e.* FROM bot_connector_deliveries d JOIN bot_connector_events e USING(receipt)
          WHERE d.installation=? AND d.event_id=?`,
          )
          .get(installation, eventId);

        const event =
          prior ??
          db
            .prepare<[string], EventRow>(
              "SELECT * FROM bot_connector_events WHERE business_key=?",
            )
            .get(businessKey);

        if (event) {
          const original = sourceEvent.parse(JSON.parse(event.source));

          if (
            event.business_key !== businessKey ||
            original.digest !== source.digest ||
            original.actorId !== source.actorId ||
            original.conversation !== source.conversation ||
            original.rootId !== source.rootId ||
            original.reference !== source.reference
          )
            throw new Error("Connector event conflict.");

          if (prior) return prior.receipt;
        }

        const receipt = event?.receipt ?? randomUUID();

        if (!event) {
          if (source.expiresAt <= now()) throw new Error("Event expired.");
          db.prepare("INSERT INTO bot_connector_events VALUES(?,?,?,?)").run(
            receipt,
            businessKey,
            JSON.stringify(source),
            now(),
          );
          const seen = new Set<string>();

          for (const candidate of binding.routes) {
            const route = connectorRoute.parse(candidate);

            const target = digest([
              route.workspaceId,
              route.assignmentId,
              route.generation,
              route.audience,
            ]);

            if (seen.has(target) || route.actorId !== source.actorId)
              throw new Error("Ambiguous route.");
            seen.add(target);
            db.prepare(
              "INSERT INTO bot_connector_requests VALUES(?,?,?,'staged')",
            ).run(randomUUID(), receipt, JSON.stringify(route));
          }
        }

        db.prepare("INSERT INTO bot_connector_deliveries VALUES(?,?,?)").run(
          installation,
          eventId,
          receipt,
        );

        return receipt;
      })
      .immediate();
  }

  function request(id: string) {
    if (!db.open || !available()) throw new Error("Request unavailable.");

    const row = db
      .prepare<
        [string],
        { receipt: string; route: string; phase: string; source: string }
      >(
        `SELECT r.receipt,r.route,r.phase,e.source FROM bot_connector_requests r JOIN bot_connector_events e USING(receipt)
        WHERE r.request=?`,
      )
      .get(id);

    if (!row) throw new Error("Request unavailable.");

    return {
      receipt: row.receipt,
      phase: row.phase,
      route: connectorRoute.parse(JSON.parse(row.route)),
      source: sourceEvent.parse(JSON.parse(row.source)),
    };
  }

  function pending() {
    if (!db.open || !available()) return [];

    return db
      .prepare<[], { request: string }>(
        `SELECT request FROM bot_connector_requests WHERE phase='staged' ORDER BY rowid`,
      )
      .all()
      .map((row) => row.request);
  }

  function dispatch(requestId: string) {
    if (!db.open || !available()) return "held";

    return db
      .transaction(() => {
        const { receipt, source, route, phase } = request(requestId);

        if (phase !== "staged") return phase;
        const current = eligibleRoute(access, source, now(), route);

        if (
          !current ||
          current.execution !== "read-only" ||
          !isDeepStrictEqual(route, current.route)
        )
          return "held";

        const sessionKey = digest([
          route.workspaceId,
          route.assignmentId,
          route.generation,
          route.audience,
          route.actorId,
          route.bindingRevision,
          source.installationId,
          source.conversation,
          ...(source.rootId ? [source.rootId] : []),
        ]);

        db.prepare(
          "UPDATE bot_connector_requests SET phase='admitted' WHERE request=?",
        ).run(requestId);
        access.reserveRequest({
          requestId,
          source,
          route,
          receipt,
          sessionKey,
        });

        return "admitted";
      })
      .immediate();
  }

  return { stage, dispatch, pending, request };
}
