import { isDeepStrictEqual } from "node:util";
import {
  experimental_requirePluginCaller,
  type ExperimentalPluginRpcHandlerContext as Context,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import { eligibleRoute } from "./bot-connector-access.js";
import {
  connectorIds,
  type SourceEvent,
  type ConnectorRoute,
} from "./bot-connector-contract.js";
import {
  createConnectorIntake,
  digest,
  type Admission,
  type ConnectorIntake,
} from "./bot-connector-intake.js";
import {
  linearContract,
  linearInspection,
  linearInstallation,
  linearSync,
  type LinearInstallation,
  type LinearObservation,
  type LinearSelector,
  type VerifiedIssue,
} from "./linear-contract.js";

export interface LinearOwners {
  directory: {
    inspect(
      pluginId: string,
      minimumVersion: string,
    ): {
      kind: string;
      pluginId?: string;
      registrationId?: string;
      artifact?: string;
      version?: string;
    };
  };
  /** Only enabled, reviewed installations with current connection and grants. */
  installations(): readonly LinearInstallation[];
  access: ConnectorIntake;
  reserveLinearRequest(input: Admission & { issue: VerifiedIssue }): void;
}

export function registerLinearConnector(
  api: PluginApi,
  db: Db,
  owners: LinearOwners,
  now = Date.now,
) {
  let closed = false;
  api.onDispose(() => {
    closed = true;
  });
  const access = owners.access;

  function registration() {
    if (closed || !api.experimental_connectorReady?.()) return null;
    const source = owners.directory.inspect(connectorIds.linear, "0.1.0");

    if (
      source.kind !== "active" ||
      source.pluginId !== connectorIds.linear ||
      !source.registrationId ||
      !source.artifact ||
      !source.version
    )
      return null;

    return {
      id: source.registrationId,
      artifact: source.artifact,
      version: source.version,
    };
  }

  function requireLinear(context: Context) {
    experimental_requirePluginCaller(context, [connectorIds.linear]);

    if (context.experimental_signal.aborted || !registration())
      throw new Error("Linear unavailable.");
  }

  function transport(input: LinearSelector) {
    if (!registration()) return null;

    const selected = owners
      .installations()
      .filter((i) =>
        "connectionId" in input
          ? i.connectionId === input.connectionId
          : i.organizationId === input.organizationId &&
            i.webhookId === input.webhookId,
      );

    if (selected.length !== 1) return null;
    const config = linearInstallation.parse(selected[0]);
    const at = now();

    return config.enabledAt <= at &&
      config.expiresAt > at &&
      (config.poll || config.webhookId)
      ? config
      : null;
  }

  function current(source: SourceEvent, route: ConnectorRoute) {
    if (source.connector !== "linear" || "rootId" in source) return null;
    const live = registration();
    const config = transport({ connectionId: source.connectionId });
    const target = access.verifiedInstallation(source);

    if (
      !config ||
      !live ||
      target?.routes.length !== 1 ||
      !isDeepStrictEqual(target.routes[0], route) ||
      live.artifact !== route.intake.artifact ||
      live.version !== route.intake.version ||
      source.installationId !== config.installationId ||
      source.workspaceId !== config.organizationId ||
      source.expiresAt !== config.expiresAt ||
      source.actorId === config.appUserId ||
      !config.actorIds.includes(source.actorId) ||
      route.organizationId !== config.organizationId ||
      route.accountId !== config.appUserId ||
      route.assignmentId !== config.assignmentId ||
      route.generation !== config.generation ||
      route.bindingRevision !== config.bindingRevision ||
      route.projectId !== config.projectId ||
      route.connectionRevision !== config.connectionRevision ||
      route.audience !== config.audience ||
      !config.teamIds.includes(route.intake.resourceId) ||
      source.eventId !== source.reference ||
      source.reference !==
        digest([
          config.organizationId,
          config.installationId,
          source.objectId,
          source.kind,
          source.revision,
        ])
    )
      return null;

    const enabled =
      source.kind === "entered"
        ? !!config.triggers.entered.length
        : (source.kind === "assigned" ||
            source.kind === "mentioned" ||
            source.kind === "created") &&
          config.triggers[source.kind];

    if (!enabled) return null;
    const eligible = eligibleRoute(access, source, now(), route);

    if (!eligible || !isDeepStrictEqual(eligible.route, route)) return null;

    return { config, live, execution: eligible.execution };
  }

  function stage(item: LinearObservation) {
    const { source } = item;
    const target = access.verifiedInstallation(source);
    const route = target?.routes[0];
    const verified = route && current(source, route);

    if (
      !verified ||
      !route ||
      item.teamId !== route.intake.resourceId ||
      item.appUserId !== verified.config.appUserId ||
      item.assignmentId !== route.assignmentId ||
      item.generation !== route.generation ||
      item.projectId !== route.projectId ||
      item.audience !== route.audience ||
      item.connectionRevision !== route.connectionRevision ||
      item.bindingRevision !== route.bindingRevision
    )
      return "unavailable" as const;

    try {
      intake.stage(source);

      return "stored" as const;
    } catch (error) {
      return error instanceof Error &&
        error.message === "Connector event conflict."
        ? ("conflict" as const)
        : ("unavailable" as const);
    }
  }

  const intake = createConnectorIntake(db, access, () => !!registration(), now);
  api.rpc.register(
    linearContract,
    {
      async "botConnectors.linear.review"(
        { request, workspaceId, principalId },
        context,
      ) {
        experimental_requirePluginCaller(context, ["tasks"]);
        const tasks = () => owners.directory.inspect("tasks", "0.0.0");
        const caller = tasks();

        if (
          context.experimental_signal.aborted ||
          caller.kind !== "active" ||
          caller.pluginId !== "tasks" ||
          !caller.registrationId ||
          !registration()
        )
          return null;
        const { route, source, phase } = intake.request(request);

        if (
          phase !== "admitted" ||
          route.workspaceId !== workspaceId ||
          route.principalId !== principalId
        )
          return null;
        const value = await inspect(source, route);

        if (
          !value ||
          context.experimental_signal.aborted ||
          tasks().registrationId !== caller.registrationId ||
          intake.request(request).phase !== "admitted"
        )
          return null;
        const { verified: issue } = value;

        return {
          request,
          fingerprint: issue.fingerprint,
          issueId: issue.issueId,
          appProjectId: route.projectId,
          assignmentId: route.assignmentId,
          generation: route.generation,
          bindingRevision: route.bindingRevision,
          organizationId: route.organizationId,
          audience: route.audience,
          account: route.accountId,
          evidence: {
            identifier: issue.identifier,
            url: issue.url,
            team: issue.team,
            previous: issue.previous,
            current: issue.current,
            assignee: issue.assignee,
            actor: issue.actor,
            kind: issue.kind,
            evidenceAt: issue.evidenceAt,
          },
        };
      },
      "botConnectors.linear.transport"(selector, context) {
        requireLinear(context);

        return transport(selector);
      },
      "botConnectors.linear.stage"(item, context) {
        requireLinear(context);

        return stage(item);
      },
    },
    { experimental_discoverable: false },
  );

  async function inspect(source: SourceEvent, route: ConnectorRoute) {
    const before = current(source, route);

    if (before?.execution !== "read-only") return null;

    let issue;

    try {
      issue = await api.sdk.plugins.callRpc({
        pluginId: connectorIds.linear,
        method: "linear.inspect",
        input: {
          connectionId: source.connectionId,
          reference: source.reference,
        },
        outputSchema: linearInspection,
        signal: AbortSignal.timeout(16000),
      });
    } catch {
      return null;
    }

    if (
      !isDeepStrictEqual(registration(), before.live) ||
      issue.state !== "verified" ||
      issue.fingerprint !== source.digest ||
      issue.issueId !== source.conversation ||
      issue.teamId !== route.intake.resourceId ||
      issue.actorId !== source.actorId ||
      issue.kind !== source.kind ||
      issue.objectId !== source.objectId ||
      issue.revision !== source.revision
    )
      return null;

    return isDeepStrictEqual(current(source, route), before)
      ? { before, verified: issue }
      : null;
  }

  async function dispatch(requestId: string) {
    if (!registration()) return "held";
    const { route, source, phase } = intake.request(requestId);

    if (source.connector !== "linear") return "held";

    if (phase !== "staged") return phase;
    const value = await inspect(source, route);

    if (!value) return "held";
    const { before, verified } = value;

    const guarded = createConnectorIntake(
      db,
      {
        ...access,
        resolve: (...args) => access.resolve(...args),
        liveGrant: (id) => access.liveGrant(id),
        reserveRequest(input) {
          if (
            !isDeepStrictEqual(input.source, source) ||
            !isDeepStrictEqual(input.route, route) ||
            !isDeepStrictEqual(current(source, route), before)
          )
            throw new Error("Linear access changed.");

          owners.reserveLinearRequest({
            ...input,
            issue: verified,
            sessionKey: digest([
              "linear",
              source.workspaceId,
              source.connectionId,
              input.sessionKey,
            ]),
          });
        },
      },
      () => isDeepStrictEqual(current(source, route), before),
      now,
    );

    return guarded.dispatch(requestId);
  }

  async function sync(connectionId: string, signal: AbortSignal) {
    const live = registration();
    const config = transport({ connectionId });
    const unavailable = { state: "unavailable" as const, count: 0 };

    if (!live || !config || signal.aborted) return unavailable;

    const result = await api.sdk.plugins.callRpc({
      pluginId: connectorIds.linear,
      method: "linear.sync",
      input: { connectionId },
      outputSchema: linearSync,
      signal,
    });

    return !signal.aborted &&
      isDeepStrictEqual(live, registration()) &&
      isDeepStrictEqual(config, transport({ connectionId }))
      ? result
      : unavailable;
  }

  async function syncApproved(signal: AbortSignal) {
    if (signal.aborted || !registration()) return;

    for (const config of owners.installations()) {
      if (signal.aborted || !registration()) break;

      try {
        const state = await sync(
          config.connectionId,
          AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        );

        if (
          state.state === "unavailable" ||
          state.state === "conflict" ||
          state.state === "history"
        )
          api.log.error(
            "Linear could not verify the current issue or its previous status. Check the connection and issue history.",
          );
      } catch {
        if (!signal.aborted)
          api.log.error(
            "Linear sync is unavailable. Check the approved installation.",
          );
      }
    }
  }

  return { dispatch, sync, syncApproved };
}
