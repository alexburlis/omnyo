import { isDeepStrictEqual } from "node:util";
import type { PluginApi } from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type { createBotAccess } from "./bot-access.js";
import {
  connectorRoute,
  sourceEvent,
  type ConnectorRoute,
  type SourceEvent,
} from "./bot-connector-contract.js";
import {
  eligibleRoute,
  owner,
  type ResolvedRoute,
} from "./bot-connector-access.js";
import {
  digest,
  type Admission,
  type ConnectorIntake,
} from "./bot-connector-intake.js";
import { setupContract } from "./connector-setup-contract.js";

export const connectorSetupMigration = `
CREATE TABLE bot_connector_enabled (
  grant_id TEXT PRIMARY KEY REFERENCES bot_grants(id),
  version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('paused','enabled')),
  changed_at INTEGER NOT NULL, role_revision INTEGER NOT NULL,
  grant_revision INTEGER NOT NULL
);
CREATE TABLE bot_connector_private (
  request TEXT PRIMARY KEY REFERENCES bot_connector_requests(request),
  grant_id TEXT NOT NULL REFERENCES bot_grants(id),
  session_key TEXT NOT NULL, received_at INTEGER NOT NULL,
  subject TEXT NOT NULL
);
CREATE INDEX bot_connector_private_history ON bot_connector_private(grant_id,received_at);
`;

type Access = Pick<
  ReturnType<typeof createBotAccess>,
  "handlers" | "connectorGrant" | "connectionGrants" | "disconnect"
>;

type Verified = NonNullable<ReturnType<Access["connectorGrant"]>>;

type Setting = {
  state: "paused" | "enabled";
  version: number;
  changed_at: number;
  role_revision: number;
  grant_revision: number;
};

export type Binding = Verified & {
  config: NonNullable<Verified["scope"]["connector"]>;
  since: number;
  version: number;
};

export function connectorGrantRef({
  scope,
  grant,
}: Verified): ConnectorRoute["intake"] {
  return {
    id: grant.id,
    revision: grant.revision,
    expiresAt: grant.expiresAt,
    operation: scope.operation,
    resourceId: scope.resourceId,
    artifact: grant.artifact,
    contract: grant.contract,
    version: grant.version,
  };
}

export function connectorBindingRevision(b: Binding) {
  return digest([
    b.scope,
    b.roleRevision,
    b.grant.id,
    b.grant.revision,
    b.grant.connectionRevision,
    b.version,
  ]);
}

export function routeFor(binding: Binding, actorId: string): ConnectorRoute {
  const { grant, scope, roleRevision } = binding;

  if (!scope.rule || !binding.config.actors.includes(actorId))
    throw new Error("Sender access changed.");

  const {
    projectId,
    workspaceId,
    profileId,
    assignmentId,
    assignmentRevision,
    generation,
    principalId,
    audience,
    organizationId,
    accountId,
    rule,
  } = scope;

  return {
    projectId,
    workspaceId,
    profileId,
    assignmentId,
    assignmentRevision,
    generation,
    principalId,
    audience,
    organizationId,
    accountId,
    rule,
    roleRevision,
    actorId,
    connectionRevision: grant.connectionRevision,
    bindingRevision: connectorBindingRevision(binding),
    intake: connectorGrantRef(binding),
  };
}

type Issuer = (entry: Binding, event: SourceEvent) => ResolvedRoute | null;

export function registeredConnectors(
  api: PluginApi,
  db: Db,
  grants: Access,
  github: ConnectorIntake,
  now = Date.now,
) {
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });

  const live = () =>
    !closed && db.open && api.experimental_connectorReady?.() === true;

  const issuers = new Map<string, Issuer>();

  type Move = (
    alias: string,
    transport: string,
    current: () => boolean,
  ) => Promise<void>;

  const moves = new Map<string, Move>();

  function bind(kind: SourceEvent["connector"], move?: Move) {
    if (moves.has(kind)) throw new Error("Duplicate credential owner.");
    moves.set(
      kind,
      move ??
        (async (alias, transport, current) => {
          const pluginId = "omnyo--" + kind + "-bot";

          const registration = () =>
            api.experimental_botSources?.inspect(pluginId, "0.1.0");

          const source = registration();

          if (
            !current() ||
            source?.kind !== "active" ||
            source.pluginId !== pluginId
          )
            throw new Error("Check the installed connector.");

          const result = await api.sdk.plugins.callRpc({
            pluginId,
            method: "botConnectors.credential.bind",
            input: { alias, transport },
            outputSchema: setupContract.bot_connector_bind.output,
            signal: AbortSignal.timeout(6000),
          });

          const latest = registration();

          if (
            !current() ||
            latest?.kind !== "active" ||
            latest.registrationId !== source.registrationId ||
            result !== "saved"
          )
            throw new Error("Check the installed connector.");
        }),
    );
  }

  const setting = (id: string) =>
    db
      .prepare<[string], Setting>(
        "SELECT * FROM bot_connector_enabled WHERE grant_id=?",
      )
      .get(id);

  function enabled(id: string): Binding | undefined {
    if (!live()) return;
    const state = setting(id);

    if (state?.state !== "enabled") return;
    const value = grants.connectorGrant(id);

    if (
      !value?.scope.connector ||
      state.role_revision !== value.roleRevision ||
      state.grant_revision !== value.grant.revision
    )
      return;

    return {
      ...value,
      config: value.scope.connector,
      since: state.changed_at,
      version: state.version,
    };
  }

  function list(operation: string) {
    if (!live()) return [];

    return db
      .prepare<[string], { id: string }>(`
     SELECT g.id FROM bot_grants g JOIN bot_connector_enabled c ON c.grant_id=g.id
     JOIN bot_access_drafts d ON (d.principal,d.operation,d.revision)=(g.principal,g.operation,g.draft_revision)
     WHERE c.state='enabled' AND g.state='active' AND json_extract(d.request,'$.scope.operation')=?
     ORDER BY g.issued_at DESC`)
      .all(operation)
      .flatMap(({ id }) => {
        const b = enabled(id);

        return b ? [b] : [];
      });
  }

  function matches(e: SourceEvent) {
    const resolve = issuers.get(e.connector);

    if (!resolve || !live()) return [];

    return list(e.connector + ".events.receive").flatMap((b) => {
      if (
        b.config.connectionId !== e.connectionId ||
        b.config.installationId !== e.installationId ||
        !b.config.actors.includes(e.actorId) ||
        !b.config.events.includes(e.kind)
      )
        return [];
      const row = resolve(b, e);

      return row && isDeepStrictEqual(routeFor(b, e.actorId), row.route)
        ? [row]
        : [];
    });
  }

  const access: ConnectorIntake = {
    ...github,
    liveGrant(id) {
      const g = github.liveGrant(id);

      return g?.request.scope.operation === "github.events.receive" &&
        !("connector" in g.request.scope && g.request.scope.connector)
        ? g
        : enabled(id)?.grant;
    },
    verifiedInstallation(e) {
      if (e.connector === "github" && e.kind !== "mention")
        return github.verifiedInstallation(e);
      const rows = matches(e);

      return rows.length === 1
        ? { selection: "unique", routes: [rows[0]!.route] }
        : null;
    },
    resolve(e, r) {
      if (e.connector === "github" && e.kind !== "mention")
        return github.resolve(e, r);
      const rows = matches(e);

      return rows.length === 1 && isDeepStrictEqual(rows[0]!.route, r)
        ? rows
        : [];
    },
    canRead(r, e, ctx) {
      if (e.connector === "github" && e.kind !== "mention")
        return github.canRead(r, e, ctx);

      return (
        r.principalId === ctx.experimental_callerUser?.userId &&
        r.workspaceId === ctx.experimental_humanActionContext?.ownerKey &&
        access.resolve(e, r).length === 1
      );
    },
  };

  function reserve(a: Admission, subject: string) {
    const { source, route, requestId, sessionKey } = a;
    const row = access.resolve(source, route)[0];

    if (
      !live() ||
      !db.inTransaction ||
      source.expiresAt <= now() ||
      row?.execution !== "read-only" ||
      row.validUntil <= now() ||
      !subject.trim() ||
      subject.length > 8192
    )
      throw new Error("Review the current connector request.");
    db.prepare("INSERT INTO bot_connector_private VALUES(?,?,?,?,?)").run(
      requestId,
      route.intake.id,
      sessionKey,
      now(),
      subject,
    );

    return requestId;
  }

  function status(grant: Verified) {
    const id = grant.grant.id;
    const s = setting(id);
    const group = grants.connectionGrants(grant.grant);
    const active = enabled(id);

    const messages = active
      ? db
          .prepare<
            [string, number, string],
            {
              requestId: string;
              eventJson: string;
              routeJson: string;
              session: string;
              actor: string;
              source: string;
              subject: string;
              kind: string;
              at: number;
              replyId: string | null;
            }
          >(`
    SELECT e.source AS eventJson,r.route AS routeJson,m.request AS requestId,m.session_key AS session,m.received_at AS at,m.subject,
      json_extract(e.source,'$.actorId') AS actor,json_extract(e.source,'$.conversation') AS source,
      json_extract(e.source,'$.kind') AS kind,o.reply AS replyId
    FROM bot_connector_private m JOIN bot_connector_requests r ON m.request=r.request
    JOIN bot_connector_events e ON e.receipt=r.receipt
    LEFT JOIN bot_connector_outbox o ON o.request=m.request
    WHERE m.grant_id=? AND r.phase='admitted' AND m.received_at>=? AND json_extract(r.route,'$.bindingRevision')=?
    ORDER BY m.received_at DESC LIMIT 50`)
          .all(id, active.since, connectorBindingRevision(active))
          .flatMap(({ eventJson, routeJson, ...message }) => {
            const route = connectorRoute.parse(JSON.parse(routeJson));
            const event = sourceEvent.parse(JSON.parse(eventJson));
            const current = eligibleRoute(access, event, now(), route);

            return current && isDeepStrictEqual(current.route, route)
              ? [message]
              : [];
          })
      : [];

    return {
      state: active ? ("enabled" as const) : ("paused" as const),
      version: digest([
        id,
        grant.grant.revision,
        grant.roleRevision,
        group.map((row) => [row.id, row.revision]),
        s ?? null,
      ]),
      permissions: group.map((row) => row.request.scope.operation),
      since: s?.changed_at ?? null,
      messages,
    };
  }

  api.rpc.register(
    setupContract,
    {
      async bot_connector_bind({ credentialKey, ...key }, ctx) {
        const principal = owner(ctx, now(), true);
        const view = await grants.handlers.bot_access_review(key, ctx);
        const { scope } = view.request;
        const config = scope.connector;
        const kind = scope.operation.split(".")[0]!;
        const move = moves.get(kind);

        const current = () =>
          live() &&
          owner(ctx, now(), true) === principal &&
          scope.workspaceId === ctx.experimental_humanActionContext?.ownerKey;

        if (
          !current() ||
          view.status !== "disconnected" ||
          !move ||
          !issuers.has(kind) ||
          config?.credentialKey !== credentialKey
        )
          throw new Error("Review the current connection first.");
        await move(credentialKey, config.details.transport ?? "", current);

        return "saved" as const;
      },
      async bot_connector_setup({ command, ...key }, ctx) {
        if (!live()) throw new Error("Connector unavailable.");
        const principal = owner(ctx, now(), true);
        const view = await grants.handlers.bot_access_review(key, ctx);
        const g = view.grant && grants.connectorGrant(view.grant.id);

        if (
          !live() ||
          !g ||
          !g.scope.connector ||
          !issuers.has(g.scope.operation.split(".")[0]!) ||
          g.scope.principalId !== principal ||
          g.scope.workspaceId !==
            ctx.experimental_humanActionContext?.ownerKey ||
          owner(ctx, now(), true) !== principal ||
          view.status !== "ready" ||
          !view.connection
        )
          throw new Error("Review the current access grant.");
        const previous = status(g);

        if (command.kind === "status") return previous;

        if (
          previous.version !== command.version ||
          command.reviewId !== view.connection.reviewId ||
          (command.kind !== "disconnect" &&
            (command.kind === "enable") === (previous.state === "enabled"))
        )
          throw new Error("The connection changed. Review access again.");

        if (command.kind === "disconnect") {
          grants.disconnect(g.grant, ctx);

          return status(g);
        }

        db.prepare(`INSERT INTO bot_connector_enabled VALUES(?,1,?,?,?,?)
       ON CONFLICT(grant_id) DO UPDATE SET version=version+1,state=excluded.state,changed_at=excluded.changed_at,
       role_revision=excluded.role_revision,grant_revision=excluded.grant_revision`).run(
          g.grant.id,
          command.kind === "enable" ? "enabled" : "paused",
          now(),
          g.roleRevision,
          g.grant.revision,
        );

        return status(g);
      },
    },
    { experimental_discoverable: false },
  );

  return {
    access,
    list,
    reserve,
    bind,
    register(kind: SourceEvent["connector"], resolve: Issuer) {
      if (issuers.has(kind)) throw new Error("Duplicate connector issuer.");
      issuers.set(kind, resolve);
    },
  };
}

export type LiveConnectors = ReturnType<typeof registeredConnectors>;
