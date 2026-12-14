import {
  botIntentSchema,
  botHostEventSchema,
  clampPermissionModeToCeiling,
  type BotIntent,
  type BotHostEvent,
  type BotReceipt,
} from "@omnyo/domain";
import {
  getThread,
  getHost,
  getSessionById,
  findProjectEnvironmentByHostPath,
} from "@omnyo/db";
import type { BotSubmissionApi, BotSourceDirectory } from "@omnyo/plugin-sdk";
import { submitRequestSchema } from "@omnyo/server-contract";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { BotLedger, botDigest, type ResolveBotPolicy } from "./bot-ledger.js";
import { resolveNewThreadClaudeProfile } from "../providers/claude-profiles.js";
import { acceptSubmission } from "./submission-accept.js";
import { assertModelAllowedForProvider } from "./thread-execution-override.js";

export function sourceScope(
  i: BotIntent,
  g: BotIntent["grants"][number],
  principalId: string,
) {
  return {
    principalId,
    projectId: i.projectId,
    profileId: i.botId,
    assignmentRevision: i.assignmentRevision,
    workspaceId: i.workspaceId,
    assignmentId: i.assignmentId,
    generation: i.generation,
    audience: i.audience,
    hostId: i.route.hostId,
    operation: g.operation,
    resourceId: g.resourceId,
    accountId: g.accountId,
    organizationId: g.organizationId,
    purpose: i.purpose,
    unattended: i.mode === "unattended",
    rule: i.rule,
  };
}

export type PrepareBotGrant = Parameters<
  NonNullable<BotSourceDirectory["registerGrantVerifier"]>
>[0];

export function createValidatedBotLedger(
  deps: LoggedPendingInteractionWorkSessionDeps,
  ownerUserId: string,
  actor: string,
  resolve: ResolveBotPolicy,
  prepare: PrepareBotGrant,
) {
  const verify: ResolveBotPolicy = (i, principal) => {
    if (principal !== actor)
      return { kind: "held", reason: "Verify the original caller." };
    const route = i.route;

    const provider = deps.providerRegistry.get(route.providerId);
    const host = getHost(deps.db, route.hostId);
    const sessionId = deps.hub.getDaemonSessionIdForHost(route.hostId);
    const session = sessionId && getSessionById(deps.db, { sessionId });

    if (
      !host ||
      !host.executionEnabled ||
      host.phase !== "active" ||
      host.destroyedAt !== null ||
      !session ||
      session.status !== "active" ||
      session.leaseExpiresAt <= Date.now() ||
      session.hostId !== host.id ||
      session.instanceId !== route.hostIdentity ||
      host.ownerUserId !== ownerUserId ||
      host.availability !== "available"
    )
      return { kind: "held", reason: "Reconnect the reviewed host." };

    if (
      !provider ||
      !provider.info.capabilities.permissionModes.includes(
        route.permissionMode,
      ) ||
      clampPermissionModeToCeiling({
        ceiling: host.maxPermissionMode,
        permissionMode: route.permissionMode,
        permissionModes: provider.info.capabilities.permissionModes,
      }) !== route.permissionMode
    )
      return {
        kind: "held",
        reason: "Review the host and provider permission ceiling.",
      };

    if (
      (route.providerId !== "codex" && route.providerId !== "claude-code") ||
      (route.providerId === "claude-code" && route.profileId === null) ||
      (route.providerId !== "claude-code" && route.profileId !== null) ||
      provider.pluginId !== "provider-" + route.providerId ||
      deps.providerRegistry.disabledProviderIds().has(route.providerId) ||
      deps.providerRegistry.isInteractiveOnly(route.providerId)
    )
      return {
        kind: "held",
        reason: "The selected provider cannot run protected work",
      };
    assertModelAllowedForProvider(deps, {
      providerId: route.providerId,
      hostId: route.hostId,
      ownerUserId,
      cwd: route.environment,
      claudeProfileId: route.profileId,
      model: route.model,
    });

    if (
      i.purpose === "private-ask" &&
      !i.grants.some(
        (g) => g.issuer === "automations" && g.operation === "private.ask",
      )
    )
      return { kind: "held", reason: "Review private Ask access." };

    const evidence = resolve(i, principal);

    if (evidence.kind === "held") return evidence;

    const singleUse: string[] = [];

    for (const grant of i.grants) {
      const changed = {
        kind: "held" as const,
        reason: "Review the current source grant and account.",
      };

      try {
        const call = prepare(
          grant.grantId,
          grant.revision,
          sourceScope(i, grant, ownerUserId),
          i.operationKey,
          i.roleRevision,
          {
            providerId: route.providerId,
            model: route.model,
            reasoningLevel: route.reasoningLevel,
          },
        );

        if (call.duration === "once") singleUse.push(grant.grantId);

        if (
          call.issuer !== grant.issuer ||
          call.artifact !== grant.artifact ||
          call.connectionRevision !== grant.connectionRevision ||
          call.grantId !== grant.grantId ||
          call.grantRevision !== grant.revision ||
          call.operationKey !== i.operationKey
        )
          return changed;
      } catch {
        return changed;
      }
    }

    return { ...evidence, singleUse };
  };

  return { ledger: new BotLedger(deps.db, verify), verify };
}

export function createBotSubmissions(
  deps: LoggedPendingInteractionWorkSessionDeps,
  ownerUserId: string,
  actor: string,
  resolve: ResolveBotPolicy,
  prepare: PrepareBotGrant,
  onAccept?: (threadId: string) => void,
): BotSubmissionApi & {
  handoff(
    id: string,
    send: Parameters<BotLedger["handoff"]>[1],
  ): Promise<BotReceipt>;
  resume(id: string): BotReceipt;
  pause(id: string, stop: (id: string) => void): void;
  cancel(id: string): BotReceipt;
  poolRoute: BotLedger["poolRoute"];
  receive(sessionId: string, id: string, event: BotHostEvent): BotReceipt;
} {
  const { ledger, verify } = createValidatedBotLedger(
    deps,
    ownerUserId,
    actor,
    resolve,
    prepare,
  );

  return {
    async handoff(id, send) {
      const queued = ledger.queuedIntent(id, actor);

      if (
        queued?.route.providerId === "claude-code" &&
        queued.route.profileId
      ) {
        const { providerId, hostId, profileId } = queued.route;

        try {
          await resolveNewThreadClaudeProfile(deps, {
            providerId,
            hostId,
            projectId: queued.projectId,
            callerUserId: ownerUserId,
            selection: { kind: "profile", profileId },
          });
        } catch {
          return ledger.handoff(
            id,
            send,
            actor,
            "Reconnect the reviewed Claude profile on the original host.",
          );
        }
      }

      return ledger.handoff(id, send, actor);
    },
    resume: (id) => ledger.resume(id, actor),
    pause: (id, stop) => ledger.pause(id, stop, actor),
    cancel: (id) => ledger.cancel(id, actor),
    poolRoute: ledger.poolRoute.bind(ledger),
    receive(sessionId, id, event) {
      const session = getSessionById(deps.db, { sessionId });

      if (
        !session ||
        session.status !== "active" ||
        session.leaseExpiresAt <= Date.now() ||
        deps.hub.getDaemonSessionIdForHost(session.hostId) !== sessionId
      )
        throw new ApiError(
          403,
          "bot_policy_hold",
          "Reconnect the original host to confirm the outcome.",
        );

      return ledger.recordHost(
        id,
        botHostEventSchema.parse(event),
        session,
        actor,
      );
    },
    async lookupReceipt(intent) {
      return ledger.lookup(actor, botIntentSchema.parse(intent), "inspect");
    },
    async reserve(intent) {
      if (intent.kind !== "source" && intent.kind !== "text")
        throw new ApiError(
          409,
          "bot_policy_hold",
          "Agent starts require a queued prompt",
        );

      return ledger.reserve(actor, intent);
    },
    async submit(input) {
      const i = botIntentSchema.parse(input.intent);
      const { text, threadId } = input;

      if (
        !!onAccept !== !!i.executionConfinement ||
        !text.trim() ||
        i.purpose !== "private-ask" ||
        (i.kind !== "turn" && i.kind !== "child") ||
        i.operationDigest !== botDigest({ text, threadId })
      )
        throw new ApiError(
          409,
          "bot_policy_hold",
          "The reviewed prompt or destination changed",
        );
      const previous = ledger.lookup(actor, i);

      if (previous) return previous;
      const r = i.route;
      const allowed = verify(i, actor);

      if (
        allowed.kind !== "verified" ||
        allowed.intentDigest !== botDigest(i) ||
        !allowed.confinement ||
        !allowed.transcriptFence ||
        !allowed.includedOnly
      )
        throw new ApiError(
          409,
          "bot_policy_hold",
          allowed.kind === "held"
            ? allowed.reason
            : "Verify the protected route",
        );

      if (threadId !== null) {
        const t = getThread(deps.db, threadId);

        if (
          !t?.protectionDigest ||
          t.ownerUserId !== ownerUserId ||
          t.projectId !== i.projectId
        )
          throw new ApiError(
            409,
            "bot_policy_hold",
            "This is not the reviewed private conversation",
          );
      }

      const environment = findProjectEnvironmentByHostPath(
        deps.db,
        i.projectId,
        r.hostId,
        r.environment,
      );

      if (environment?.status !== "ready")
        throw new ApiError(
          409,
          "bot_policy_hold",
          "Restore the reviewed environment before running.",
        );

      const message = {
        input: [{ type: "text", text, mentions: [] }],
        model: r.model,
        permissionMode: r.permissionMode,
        reasoningLevel: r.reasoningLevel,
      };

      const request = submitRequestSchema.parse({
        version: 1,
        storeId: i.storeId,
        submissionId: "sub_" + botDigest([actor, i.operationKey]).slice(0, 32),
        attachments: [],
        action:
          threadId === null
            ? {
                kind: "new-thread",
                thread: {
                  ...message,
                  projectId: i.projectId,
                  providerId: r.providerId,
                  origin: "plugin",
                  originPluginId: "automations",
                  environment: { type: "reuse", environmentId: environment.id },
                  ...(r.profileId && {
                    claudeProfile: { kind: "profile", profileId: r.profileId },
                  }),
                },
              }
            : { kind: "thread-message", threadId, message },
      });

      await acceptSubmission(deps, {
        actor: { kind: "plugin", pluginId: "automations" },
        launchedByThreadId: null,
        ownerUserId,
        request,
        protection: { ledger, actor, intent: i, onAccept },
      });
      const result = ledger.lookup(actor, i);

      if (!result) throw new Error("Missing bot reservation after acceptance");

      return result;
    },
  };
}
