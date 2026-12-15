import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import {
  experimental_requirePluginCaller,
  type ExperimentalPluginRpcHandlerContext as Context,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import { eligibleRoute, type ResolvedRoute } from "./bot-connector-access.js";
import {
  connectorIds,
  type ConnectorRoute,
  type ReplyRecord,
  type SourceEvent,
} from "./bot-connector-contract.js";
import {
  digest,
  type Admission,
  type ConnectorIntake,
} from "./bot-connector-intake.js";
import {
  registerBotConnectors,
  type ConnectorBoundary,
} from "./bot-connectors.js";
import {
  asEvent,
  conversationKey,
  publicTransport,
  resolveInstallation,
  slackBinding,
  slackContract,
  slackInspection,
  slackRoute,
  slackStatus,
  type SlackBinding,
  type VerifiedSlack,
} from "./slack-contract.js";
import { slackDelivery } from "./slack-delivery.js";

/** Supply only verified, current built-in installations and the transactional
 * request owner. Stored events never authorize execution by themselves. */
export interface SlackOwners {
  access: ConnectorIntake;
  /** Pass api.experimental_botSources from the active Automations handle. */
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
  transport(): SlackBinding | null;
  draftText?: string;
  reserveSlackRequest(input: Admission & { text: string }): void;
}

type Inspection = VerifiedSlack & { registrationId: string };

type Subject = Pick<ReplyRecord, "source" | "route">;

type Scope = {
  subject: Subject;
  verified: Inspection | null;
  record?: ReplyRecord;
};

function atDestination(
  current: ResolvedRoute,
  verified: VerifiedSlack | null,
): ResolvedRoute {
  const { destination: target } = current;

  if (!verified)
    return { ...current, execution: "unavailable", destination: null };
  const { source, result } = verified;

  if (
    !target ||
    target.grant.artifact !== current.route.intake.artifact ||
    target.grant.version !== current.route.intake.version ||
    target.conversation !== source.channelId ||
    target.workspaceId !== source.teamId ||
    target.thread !== source.rootTs ||
    target.visibility !== (source.audience === "dm" ? "direct" : "channel")
  )
    return { ...current, destination: null };

  return {
    ...current,
    destination: {
      ...target,
      sender: result.bot,
      recipient: result.channel,
      audience:
        result.visibility === "dm"
          ? result.sender
          : result.visibility + " channel " + result.channel,
      slack: {
        audienceRevision: result.audienceRevision,
        workspace: result.workspace,
        sender: result.sender,
        botUserId: source.botUserId,
        visibility: result.visibility,
      },
    },
  };
}

export function registerSlackConnectors(
  api: PluginApi,
  db: Db,
  owners: SlackOwners,
  now = Date.now,
) {
  const access = owners.access;
  const delivery = slackDelivery(api, now);
  const scope = new AsyncLocalStorage<Scope>();
  let closed = false;
  const ready = () => !closed && api.experimental_connectorReady?.() === true;
  api.onDispose(() => {
    closed = true;
    scope.disable();
  });

  function registration() {
    if (!ready()) return null;
    const source = owners.directory.inspect(connectorIds.slack, "0.1.0");

    if (
      source.kind !== "active" ||
      source.pluginId !== connectorIds.slack ||
      !source.registrationId ||
      !source.artifact ||
      !source.version
    )
      return null;

    return {
      registrationId: source.registrationId,
      artifact: source.artifact,
      version: source.version,
    };
  }

  function transport() {
    if (!registration()) return null;
    const value = owners.transport();

    if (!value) return null;
    const binding = slackBinding.parse(value);

    const installations = binding.installations.filter(
      (i) => i.expiresAt > now(),
    );

    return installations.length ? { ...binding, installations } : null;
  }

  function requireSlack(context: Context) {
    experimental_requirePluginCaller(context, [connectorIds.slack]);

    if (context.experimental_signal.aborted || !registration())
      throw new Error("Slack is unavailable.");
  }

  function current(
    source: SourceEvent,
    route: ConnectorRoute,
    proof: Inspection,
  ) {
    const live = registration();

    if (
      live?.registrationId !== proof.registrationId ||
      live.artifact !== route.intake.artifact ||
      live.version !== route.intake.version
    )
      return false;
    const config = transport();
    const target = config && resolveInstallation(config, proof.source);

    return (
      !!target &&
      target.connectionRevision === route.connectionRevision &&
      isDeepStrictEqual(
        source,
        asEvent({ ...proof.source, eventId: source.eventId }, target),
      ) &&
      proof.conversationKey === conversationKey(proof.source, route)
    );
  }

  function proofFor(source: SourceEvent, route: ConnectorRoute) {
    const active = scope.getStore();

    if (
      !active?.verified ||
      !isDeepStrictEqual(active.subject.route, route) ||
      !isDeepStrictEqual(active.subject.source, source) ||
      !current(source, route, active.verified)
    )
      return null;

    return active.verified;
  }

  async function status(installationId: string, teamId: string) {
    if (
      !transport()?.installations.some(
        (i) => i.installationId === installationId && i.teamId === teamId,
      )
    )
      return { http: "unavailable" as const, lastRateLimit: null };

    return api.sdk.plugins.callRpc({
      pluginId: connectorIds.slack,
      method: "slack.status",
      input: { installationId, teamId },
      signal: AbortSignal.timeout(3000),
      outputSchema: slackStatus,
    });
  }

  async function inspect(
    { source, route }: Subject,
    dispatch = false,
  ): Promise<Inspection | null> {
    const live = registration();

    if (
      !live ||
      live.artifact !== route.intake.artifact ||
      live.version !== route.intake.version ||
      source.connector !== "slack" ||
      route.intake.resourceId !== source.conversation
    )
      return null;
    const base = eligibleRoute(access, source, now(), route);

    if (
      !base ||
      (dispatch && base.execution !== "read-only") ||
      !isDeepStrictEqual(base.route, route)
    )
      return null;
    const config = transport();

    const matches = config?.installations.filter(
      (i) =>
        i.installationId === source.installationId &&
        i.teamId === source.workspaceId &&
        i.connectionId === source.connectionId &&
        i.connectionRevision === route.connectionRevision,
    );

    if (!config || matches?.length !== 1) return null;

    try {
      const state = await status(source.installationId, source.workspaceId);

      if (config.mode === "http" && state.http !== "ready") return null;

      const proof = await api.sdk.plugins.callRpc({
        pluginId: connectorIds.slack,
        method: "slack.inspect",
        input: slackRoute(source, route),
        signal: AbortSignal.timeout(16000),
        outputSchema: slackInspection,
      });

      if (
        !proof.source ||
        !current(source, route, {
          ...proof,
          registrationId: live.registrationId,
        }) ||
        (proof.result.visibility === "dm") !==
          (proof.source.audience === "dm") ||
        digest([proof.result.text]) !== source.revision
      )
        return null;

      return { ...proof, registrationId: live.registrationId };
    } catch {
      // INVARIANT: Transport failure blocks work and delivery but preserves private reading.
      return null;
    }
  }

  let staging: SourceEvent | null = null;

  const boundary: ConnectorBoundary = {
    verifiedInstallation(source) {
      if (source.connector === "slack" && !isDeepStrictEqual(source, staging))
        return null;

      return access.verifiedInstallation(source);
    },
    canRead: (...args) => access.canRead(...args),
    liveGrant: (id) => access.liveGrant(id),
    stopRequest: (id) => access.stopRequest(id),
    reserveRequest(input) {
      if (input.source.connector !== "slack")
        return access.reserveRequest(input);
      const proof = proofFor(input.source, input.route);

      if (!proof) throw new Error("Slack source changed.");
      owners.reserveSlackRequest({
        ...input,
        sessionKey: proof.conversationKey,
        text: proof.result.text,
      });

      if (owners.draftText) service.draft(input.requestId, owners.draftText);
    },
    resolve(source, route) {
      const routes = access.resolve(source, route);

      if (source.connector !== "slack") return routes;

      if (route.intake.resourceId !== source.conversation) return [];
      const proof = proofFor(source, route);

      return routes.map((candidate) => atDestination(candidate, proof));
    },
    async withReview(record, command, review) {
      if (record.source.connector !== "slack") return review();
      const phase = record.delivery.phase;

      const needsInspection =
        (!command ||
          ["approve", "send", "withdraw", "save"].includes(command.action)) &&
        phase !== "delivered" &&
        phase !== "cancelled" &&
        phase !== "uncertain" &&
        phase !== "sending";

      const verified = needsInspection ? await inspect(record) : null;

      return scope.run({ subject: record, record, verified }, review);
    },
    async send(attempt, authorize) {
      const active = scope.getStore();

      if (!active?.record || !active.verified) return { outcome: "unknown" };

      return delivery.send(active.record, active.verified, attempt, () =>
        scope.run(active, authorize),
      );
    },
    async reconcile(attempt) {
      const record = scope.getStore()?.record;

      if (!record || record.source.connector !== "slack" || !registration())
        return { outcome: "unknown" };

      return delivery.reconcile(record, attempt);
    },
  };

  const service = registerBotConnectors(api, db, boundary, now);
  api.rpc.register(
    slackContract,
    {
      "botConnectors.slack.transport"(_, context) {
        requireSlack(context);
        const binding = transport();

        return binding && publicTransport(binding);
      },
      "botConnectors.slack.stage"(item, context) {
        requireSlack(context);
        const config = transport();
        const installation = config && resolveInstallation(config, item);

        if (!installation) return "unavailable";

        if (item.kind !== "request") {
          service.invalidate(
            "slack",
            item.installationId,
            item.teamId,
            item.channelId,
            item.sourceKey,
            item.messageTs,
          );

          return "stored";
        }

        staging = asEvent(item, installation);

        try {
          service.stage(staging);

          return "stored";
        } catch (error) {
          return error instanceof Error &&
            error.message === "Connector event conflict."
            ? "conflict"
            : "unavailable";
        } finally {
          staging = null;
        }
      },
      "botConnectors.slack.claim"(input, context) {
        requireSlack(context);

        return { attemptId: input.attemptId, claimed: delivery.take(input) };
      },
    },
    { experimental_discoverable: false },
  );

  /** The request worker drains pending() after activation and durable intake.
   * Provider reads and agent starts must stay off the acknowledgement path. */
  async function dispatch(requestId: string) {
    if (!ready() || !db.open) return "held" as const;
    const request = service.request(requestId);

    if (request.source.connector !== "slack" || request.phase !== "staged")
      return service.dispatch(requestId);
    const verified = await inspect(request, true);

    if (!verified) return "held";

    return scope.run({ subject: request, verified }, () =>
      service.dispatch(requestId),
    );
  }

  return {
    stage: service.stage,
    request: service.request,
    pending: service.pending,
    dispatch,
    draft: service.draft,
    withdraw: service.withdraw,
    settle: service.settle,
    handlers: service.handlers,
    status,
    close() {
      closed = true;
      scope.disable();
      service.close();
    },
  };
}
