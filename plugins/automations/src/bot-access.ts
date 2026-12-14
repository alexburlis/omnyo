import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type {
  BotSourceAdapter,
  BotSourceDirectory,
  BotSourceEvidence,
  BotSourceScope,
  BotSourceCall,
  BotSourceReader,
  BotSourceRegistration,
  ExperimentalPluginRpcHandlerContext as Context,
  ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import {
  accessId,
  botAccessContract,
  requestedScope,
  type AccessKey,
  type AccessRequest,
  type AccessView,
  type PolicyHold,
} from "./bot-access-contract.js";
import {
  callFor,
  createAccessStore,
  publicGrant,
  scopeFor,
  type Binding,
  type StoredGrant,
} from "./bot-access-store.js";
import type { Db } from "./data.js";
import { localSchema, proposalSchema } from "./bot-profile-contract.js";
import {
  draftOperation,
  pullTarget,
  watchTarget,
} from "./bot-operation-catalog.js";
import { assignmentRules } from "./bot-access-policy.js";
import { connectorOperation } from "./bot-connector-catalog.js";
import { mapping } from "./bot-operations.js";

export interface BotAccessPolicy {
  check(
    scope: BotSourceScope,
    phase: "review" | "execute",
    sessionId: string,
  ): "allowed" | PolicyHold;
}

interface Options {
  db: Db;
  directory?: BotSourceDirectory;
  policy?: BotAccessPolicy;
  withdrawConnector?: (id: string) => void;
  onGrantChange?: (principal: string) => void;
  now?: () => number;
}

type ActiveSource = Extract<BotSourceRegistration, { kind: "active" }> & {
  adapter: BotSourceAdapter;
};

type Evidence = Extract<BotSourceEvidence, { kind: "connected" }>;

interface Verified {
  source: ActiveSource;
  binding: Binding;
  evidence: Evidence;
  scope: BotSourceScope;
  reviewId: string;
}

type Handlers = ExperimentalPluginRpcHandlersWithContext<
  typeof botAccessContract
>;

function sameBinding(grant: StoredGrant, binding: Binding) {
  return (
    grant.issuer === binding.issuer &&
    grant.artifact === binding.artifact &&
    grant.version === binding.version &&
    grant.contract === binding.contract &&
    grant.connectionRevision === binding.connectionRevision
  );
}

function sourceReady(source: BotSourceRegistration): source is ActiveSource {
  return (
    source.kind === "active" && source.adapter?.contract === "scoped-read-v1"
  );
}

function requireAdmin(context: Context, now: number) {
  const session = context.experimental_humanActionContext;
  const user = context.experimental_callerUser;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    context.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !session?.ownerAdminInteractive ||
    !session.ownerKey ||
    !session.ownerInteractive ||
    session.expiresAt <= now
  )
    throw new Error("Open a verified owner app to manage bot access.");

  return {
    principal: user.userId,
    session: session.sessionId,
    owner: session.ownerKey,
  };
}

function changed(): never {
  throw new Error("Access changed. Review the current request again.");
}

function scopeOf(call: BotSourceCall) {
  const { principalId, projectId, ...detail } = call.scope;

  return { principalId, projectId, ...requestedScope.parse(detail) };
}

export function createBotAccess({
  db,
  directory,
  policy,
  withdrawConnector,
  onGrantChange,
  now = Date.now,
}: Options) {
  const store = createAccessStore(db);

  function inspect(operation: string): BotSourceRegistration {
    const target = mapping(operation);

    if (!target) return { kind: "unsupported" };

    return (
      directory?.inspect(target.pluginId, target.minimum) ?? {
        kind: "host-unavailable",
      }
    );
  }

  function current(verified: Verified) {
    const live = inspect(verified.scope.operation);

    if (
      !sourceReady(live) ||
      live.registrationId !== verified.source.registrationId ||
      live.artifact !== verified.binding.artifact ||
      live.adapter !== verified.source.adapter ||
      now() >= verified.evidence.validUntil
    )
      changed();

    return live.adapter;
  }

  function allowed(
    scope: BotSourceScope,
    phase: "review" | "execute",
    session: string,
  ) {
    if (!policy) return "host-unavailable";

    if (!directory?.activeGrantSession) return "host-unavailable";

    if (!directory.activeGrantSession(scope.principalId, session))
      return "session-expired";

    const local = policy.check(scope, phase, session);

    return local === "allowed"
      ? (directory.checkScope?.(scope) ?? "host-unavailable")
      : local;
  }

  function reviewId(
    request: AccessRequest,
    principal: string,
    source: ActiveSource,
    binding: Binding,
  ) {
    const grant = store.latest(principal, request);

    return createHash("sha256")
      .update(
        JSON.stringify([
          request,
          principal,
          source.registrationId,
          binding,
          grant && publicGrant(grant, now()),
        ]),
      )
      .digest("hex");
  }

  async function resolve(
    principal: string,
    request: AccessRequest,
    session: string,
    phase: "review" | "execute",
  ): Promise<{ view: AccessView; verified?: Verified }> {
    const scope = scopeFor(principal, request);
    const target = mapping(scope.operation);
    const initial = store.latest(principal, request);
    const grant = initial ? publicGrant(initial, now()) : null;

    const view: AccessView = {
      version: 1,
      request,
      grant,
      pluginId: target?.pluginId ?? null,
      publisher: null,
      connection: null,
      status: "unsupported",
    };

    const hold = (status: AccessView["status"]) => ({
      view: { ...view, status },
    });

    const eligibility = allowed(scope, phase, session);

    if (!target) return hold("unsupported");

    if (eligibility !== "allowed") return hold(eligibility);
    const source = inspect(scope.operation);

    if ("publisher" in source) view.publisher = source.publisher;

    if (source.kind !== "active") return hold(source.kind);

    if (!sourceReady(source) || source.pluginId !== target.pluginId)
      return hold("unavailable");

    let evidence: BotSourceEvidence;

    try {
      evidence = await source.adapter.describe(structuredClone(scope));
    } catch {
      return hold("unavailable");
    }

    const active = inspect(scope.operation);

    if (
      !sourceReady(active) ||
      active.registrationId !== source.registrationId ||
      active.adapter !== source.adapter
    )
      return hold("stale");
    const prior = store.latest(principal, request);
    view.grant = prior ? publicGrant(prior, now()) : null;
    const recheck = allowed(scope, phase, session);

    if (recheck !== "allowed") return hold(recheck);

    if (evidence.kind !== "connected") return hold(evidence.kind);

    if (
      evidence.accountId !== scope.accountId ||
      evidence.organizationId !== scope.organizationId
    )
      return hold("wrong-account");

    if (evidence.resourceId !== scope.resourceId) return hold("wrong-resource");

    if (
      !Array.isArray(evidence.operations) ||
      !evidence.operations.includes(scope.operation)
    )
      return hold("denied");

    if (
      !Number.isSafeInteger(evidence.validatedAt) ||
      !Number.isSafeInteger(evidence.validUntil) ||
      evidence.validatedAt > now() ||
      evidence.validatedAt < 0 ||
      evidence.validUntil <= now() ||
      !accessId.safeParse(evidence.connectionRevision).success ||
      !accessId.safeParse(evidence.accountLabel).success ||
      !accessId.safeParse(evidence.resourceLabel).success
    )
      return hold("stale");

    const {
      accountLabel,
      resourceLabel,
      connectionRevision,
      validatedAt,
      validUntil,
    } = evidence;

    const binding: Binding = {
      issuer: source.pluginId,
      version: source.version,
      artifact: source.artifact,
      contract: source.adapter.contract,
      connectionRevision,
      accountLabel,
      resourceLabel,
    };

    const token = reviewId(request, principal, source, binding);
    view.connection = {
      accountLabel,
      resourceLabel,
      validatedAt,
      validUntil,
      reviewId: token,
    };
    view.status =
      view.grant?.state === "reserved" || view.grant?.state === "reconciling"
        ? "reserved"
        : view.grant?.state === "active" &&
            prior &&
            sameBinding(prior, binding) &&
            allowed(scope, phase, prior.sessionId) === "allowed"
          ? "ready"
          : "review";

    return {
      view,
      verified: { scope, source, binding, evidence, reviewId: token },
    };
  }

  async function review(key: AccessKey, context: Context) {
    const { principal, session, owner } = requireAdmin(context, now());
    const request = store.request(principal, key);

    if (request.scope.workspaceId !== owner) changed();
    const result = await resolve(principal, request, session, "review");
    const live = requireAdmin(context, now());

    if (
      live.principal !== principal ||
      live.session !== session ||
      live.owner !== owner
    )
      changed();
    store.request(principal, key);

    return result;
  }

  function checkReview(
    key: AccessKey & { reviewId: string },
    context: Context,
    verified: Verified,
  ) {
    const { principal, session } = requireAdmin(context, now());
    const draft = store.request(principal, key);

    if (
      principal !== verified.scope.principalId ||
      context.experimental_humanActionContext?.ownerKey !==
        verified.scope.workspaceId ||
      verified.reviewId !== key.reviewId ||
      reviewId(draft, principal, verified.source, verified.binding) !==
        key.reviewId ||
      allowed(verified.scope, "review", session) !== "allowed"
    )
      changed();
    current(verified);

    return { principal, session };
  }

  async function reconcile(
    grant: StoredGrant,
    call: BotSourceCall,
    cancel: boolean,
  ) {
    const source = inspect(call.scope.operation);

    if (
      !sourceReady(source) ||
      source.pluginId !== grant.issuer ||
      source.version !== grant.version ||
      source.artifact !== grant.artifact ||
      source.adapter.contract !== grant.contract
    )
      return;

    try {
      if (cancel) await source.adapter.cancel(structuredClone(call));
      const live = inspect(call.scope.operation);

      if (!sourceReady(live) || live.registrationId !== source.registrationId)
        return;
      const result = await live.adapter.reconcile(structuredClone(call));

      const after = inspect(call.scope.operation);

      if (
        result === "unknown" ||
        !sourceReady(after) ||
        after.registrationId !== source.registrationId
      )
        return;
      store.settle(
        call,
        result === "cancelled" ? null : accessId.parse(result.receiptId),
      );
    } catch {
      return;
    }
  }

  function revoke(grant: StoredGrant, reason: string) {
    store.revoke(grant, reason, now());

    if (connectorOperation(grant.request.scope.operation))
      withdrawConnector?.(grant.id);
  }

  const handlers: Handlers = {
    bot_access_memories({ projectId, assignmentId }, context) {
      const { principal, owner, session } = requireAdmin(context, now());
      const source = inspect("memory.read");

      if (
        !directory?.activeGrantSession(principal, session) ||
        !sourceReady(source) ||
        source.pluginId !== "memory" ||
        !source.adapter.resources ||
        directory.checkScope({
          projectId,
          principalId: principal,
          operation: "memory.read",
          hostId: "coordinator",
        }) !== "allowed"
      )
        changed();
      store.list(principal, owner, projectId, assignmentId);

      return [...source.adapter.resources(projectId)];
    },
    bot_access_list({ projectId, assignmentId }, context) {
      const { principal, owner, session } = requireAdmin(context, now());

      if (
        !directory?.activeGrantSession(principal, session) ||
        directory.checkScope({
          projectId,
          principalId: principal,
          operation: "bot_access_list",
          hostId: "coordinator",
        }) !== "allowed"
      )
        changed();
      const requests = store.list(principal, owner, projectId, assignmentId);

      const proposal = db
        .prepare<[string, string, number], { draft: string }>(
          `SELECT p.draft FROM bot_profile_proposals p JOIN bot_assignments a
          ON a.profile_id=p.accepted_by AND a.project_id=p.project_id
          WHERE a.id=? AND a.generation=1 AND p.owner=? AND p.expires_at>?`,
        )
        .get(assignmentId, principal, now());

      const suggestions = proposal
        ? (proposalSchema.parse(JSON.parse(proposal.draft)).reads ?? [])
        : [];

      return {
        requests,
        suggestions,
        rules: assignmentRules(db, assignmentId),
      };
    },
    bot_access_save(input, context) {
      const { principal, session, owner } = requireAdmin(context, now());

      if (input.scope.workspaceId !== owner) changed();
      const permission = allowed(scopeFor(principal, input), "review", session);

      if (
        permission === "assignment-changed" ||
        !directory?.checkScope ||
        !directory.activeGrantSession ||
        !policy ||
        permission === "session-expired"
      )
        throw new Error(
          "Verify the bot assignment and host before saving access.",
        );

      return store.save(principal, input);
    },
    async bot_access_review(key, context) {
      return (await review(key, context)).view;
    },
    async bot_access_allow(input, context) {
      const { view, verified } = await review(input, context);

      if (!verified || view.status !== "review") changed();
      const { scope, binding } = verified;

      if (
        (connectorOperation(scope.operation) &&
          (input.duration !== "rule" || input.expiresAt === null)) ||
        ((scope.operation === "github.reviews.read" ||
          draftOperation(scope.operation)) &&
          input.duration !== "project") ||
        (scope.operation === "github.diff.read" &&
          scope.purpose === "private-pr-review" &&
          (scope.unattended || input.duration !== "project")) ||
        (input.duration === "rule" && !scope.rule) ||
        (input.duration === "project" &&
          (scope.rule || input.expiresAt === null)) ||
        (input.expiresAt !== null && input.expiresAt <= now()) ||
        (scope.unattended && input.duration === "once")
      )
        throw new Error("Review the duration and background access.");
      db.transaction(() => {
        const { principal, session } = checkReview(input, context, verified);
        const previous = store.latest(principal, input);

        if (previous?.pending)
          throw new Error("Reconcile pending reads before renewing.");

        if (previous?.state === "active")
          revoke(previous, "Replaced after access review");

        store.issue(principal, session, input, binding, now());
      }).immediate();
      onGrantChange?.(scope.principalId);

      return (await review(input, context)).view;
    },
    async bot_access_test(input, context) {
      const { view, verified } = await review(input, context);

      if (!verified || view.status !== "ready") changed();

      if (
        connectorOperation(verified.scope.operation) ||
        draftOperation(verified.scope.operation)
      )
        changed();
      let tested = false;

      const check = () => {
        checkReview(input, context, verified);
        const grant = store.get(view.grant!.id);

        if (
          allowed(verified.scope, "review", grant.sessionId) !== "allowed" ||
          grant.state !== "active"
        )
          changed();
      };

      check();

      try {
        await verified.source.adapter.test(
          structuredClone(verified.scope),
          verified.binding.connectionRevision,
          () => {
            if (tested) changed();
            check();
            tested = true;
          },
        );
      } catch {
        throw new Error("Read test failed. Check this connection again.");
      }

      if (!tested) changed();
      check();
      const after = await review(input, context);

      if (
        after.view.status !== "ready" ||
        after.verified?.reviewId !== input.reviewId
      )
        changed();

      return after.view;
    },
    async bot_access_revoke(input, context) {
      const { principal, owner } = requireAdmin(context, now());
      const grant = store.get(input.grantId);

      if (
        grant.principal !== principal ||
        grant.request.scope.workspaceId !== owner ||
        grant.request.projectId !== input.projectId ||
        grant.request.operationId !== input.operationId ||
        grant.request.revision !== input.revision
      )
        changed();

      if (grant.state !== "revoked") {
        if (grant.revision !== input.grantRevision) changed();
        db.transaction(() =>
          revoke(grant, "Revoked by granting owner"),
        ).immediate();
        onGrantChange?.(principal);
      }

      await Promise.all(
        store
          .pending(grant)
          .map((row) => reconcile(grant, callFor(grant, row), true)),
      );

      return { state: store.pending(grant).length ? "reconciling" : "revoked" };
    },
    bot_access_used_by(input, context) {
      const { principal, session } = requireAdmin(context, now());

      if (
        context.experimental_humanActionContext?.ownerKey !== input.workspaceId
      )
        changed();

      return store.usage(principal, input.pluginId).flatMap((row) => {
        const scope = scopeFor(principal, row.request);

        if (
          scope.workspaceId !== input.workspaceId ||
          scope.organizationId !== input.organizationId ||
          scope.accountId !== input.accountId ||
          allowed(scope, "review", session) !== "allowed"
        )
          return [];

        return [{ request: row.request, grant: publicGrant(row, now()) }];
      });
    },
  };

  function liveGrant(call: BotSourceCall) {
    const grant = store.get(call.grantId);
    const scope = scopeFor(grant.principal, grant.request);

    if (
      connectorOperation(scope.operation) ||
      draftOperation(scope.operation) ||
      grant.revision !== call.grantRevision ||
      grant.connectionRevision !== call.connectionRevision ||
      grant.state === "revoked" ||
      (grant.expiresAt !== null && grant.expiresAt <= now()) ||
      JSON.stringify(scope) !== JSON.stringify(scopeOf(call)) ||
      allowed(scope, "execute", grant.sessionId) !== "allowed"
    )
      changed();
    store.request(grant.principal, grant.request);

    return grant;
  }

  async function read(input: BotSourceCall) {
    const call = structuredClone(input);
    accessId.parse(call.operationKey);
    const grant = liveGrant(call);

    const { verified } = await resolve(
      grant.principal,
      grant.request,
      grant.sessionId,
      "execute",
    );

    if (!verified || !sameBinding(grant, verified.binding)) changed();

    const guard = () => {
      current(verified);

      return liveGrant(call);
    };

    const previous = db
      .transaction(() => {
        const latest = guard();
        const existing = store.lookup(latest.principal, call.operationKey);

        if (existing) {
          if (
            existing.grantId !== grant.id ||
            existing.grantRevision !== grant.revision
          )
            changed();

          return existing;
        }

        if (latest.state !== "active") changed();
        store.reserve(latest, call.operationKey);

        return null;
      })
      .immediate();

    if (previous?.state === "reserved") await reconcile(grant, call, false);

    if (!previous) {
      let issued = false;

      try {
        const receipt = await current(verified).read(
          structuredClone(call),
          () => {
            if (
              issued ||
              store.lookup(grant.principal, call.operationKey)?.state !==
                "reserved"
            )
              changed();
            guard();
            issued = true;
          },
          guard,
        );

        if (!issued) changed();
        store.settle(call, accessId.parse(receipt.receiptId));
      } catch {
        return { state: "held" } as const;
      }
    }

    guard();

    if (!previous || previous.state === "reserved") {
      const delivery = await resolve(
        grant.principal,
        grant.request,
        grant.sessionId,
        "execute",
      );

      if (!delivery.verified || !sameBinding(grant, delivery.verified.binding))
        changed();
      guard();
    }

    const stored = store.lookup(grant.principal, call.operationKey);

    if (stored?.state !== "completed") return { state: "held" } as const;

    return { state: "completed", receiptId: stored.receipt } as const;
  }

  async function resolveJob(keys: AccessKey[], context: Context) {
    const views = await Promise.all(
      keys.map((key) => handlers.bot_access_review(key, context)),
    );

    return {
      ready:
        views.length > 0 &&
        views.every(
          (view) => !view.request.required || view.status === "ready",
        ),
      omitted: views.filter(
        (view) => !view.request.required && view.status !== "ready",
      ),
      views,
    };
  }

  function prepare(
    grantId: string,
    grantRevision: number,
    scope: BotSourceScope,
    operationKey: string,
  ) {
    if (watchTarget(scope) || scope.operation === "github.reviews.read")
      changed();

    return prepareRead(grantId, grantRevision, scope, operationKey);
  }

  function prepareRead(
    grantId: string,
    grantRevision: number,
    scope: BotSourceScope,
    operationKey: string,
  ) {
    const grant = store.get(grantId);
    const call = { ...callFor(grant, { grantRevision, operationKey }), scope };
    liveGrant(call);

    return call;
  }

  function verifyForExecution(
    grantId: string,
    revision: number,
    scope: BotSourceScope,
    key: string,
    roleRevision: number,
    route: { providerId: string; model: string; reasoningLevel: string },
  ) {
    accessId.parse(key);
    const call = prepare(grantId, revision, scope, key);
    const grant = store.get(grantId);
    const source = inspect(scope.operation);

    const profile = db
      .prepare<[string, string, string], { revision: number; local: string }>(
        `SELECT coalesce(a.pinned_revision,p.role_revision) revision,a.local
       FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
       WHERE a.id=? AND p.id=? AND p.owner=?`,
      )
      .get(scope.assignmentId, scope.profileId, scope.workspaceId);

    const reviewedRole =
      profile &&
      profile.revision !== roleRevision &&
      scope.unattended &&
      !scope.rule &&
      (scope.operation === "schedule.input" ||
        scope.operation === "private.ask") &&
      db
        .prepare(`SELECT 1 FROM bot_schedules b JOIN automations j ON j.id=b.automation_id
       WHERE j.bot_action=b.revision AND b.phase IN ('active','paused','handover')
       AND j.project_id=? AND json_extract(b.review,'$.access.target.assignmentId')=?
       AND json_extract(b.review,'$.access.assignmentRevision')=?
       AND json_extract(b.review,'$.access.roleRevision')=?
       AND ((json_extract(b.review,'$.access.grantId')=? AND json_extract(b.review,'$.access.grantRevision')=?)
         OR (json_extract(b.review,'$.access.inputGrant.id')=? AND json_extract(b.review,'$.access.inputGrant.revision')=?))`)
        .get(
          scope.projectId,
          scope.assignmentId,
          scope.assignmentRevision,
          roleRevision,
          grantId,
          revision,
          grantId,
          revision,
        );

    if (
      !profile ||
      (profile.revision !== roleRevision && !reviewedRole) ||
      grant.state !== "active" ||
      !sourceReady(source) ||
      source.pluginId !== grant.issuer ||
      source.artifact !== grant.artifact ||
      source.version !== grant.version ||
      source.adapter.contract !== grant.contract
    )
      changed();
    const local = localSchema.parse(JSON.parse(profile.local));

    if (
      scope.operation !== "schedule.input" &&
      ((local.providerId && local.providerId !== route.providerId) ||
        (local.model && local.model !== route.model) ||
        (local.reasoning && local.reasoning !== route.reasoningLevel))
    )
      changed();

    return {
      ...call,
      issuer: grant.issuer,
      artifact: grant.artifact,
      duration: grant.duration,
    };
  }

  function reviewAccess(watch: BotSourceScope, revision: string) {
    const scope = {
      ...watch,
      operation: "github.diff.read",
      purpose: "private-pr-review",
      unattended: false,
      rule: null,
    };

    const matches = store
      .usage(scope.principalId, "workspace-github")
      .filter(
        (grant) =>
          grant.state === "active" &&
          grant.duration === "project" &&
          grant.expiresAt !== null &&
          grant.expiresAt > now() &&
          grant.connectionRevision === revision &&
          isDeepStrictEqual(scopeFor(grant.principal, grant.request), scope) &&
          allowed(scope, "execute", grant.sessionId) === "allowed",
      );

    const grant = matches[0];
    const source = inspect(scope.operation);

    if (
      matches.length !== 1 ||
      !grant ||
      !sourceReady(source) ||
      !source.adapter.reviewChanges ||
      source.pluginId !== grant.issuer ||
      source.version !== grant.version ||
      source.artifact !== grant.artifact ||
      source.adapter.contract !== grant.contract
    )
      return null;
    store.request(grant.principal, grant.request);

    return {
      scope,
      id: grant.id,
      revision: grant.revision,
      registration: source.registrationId,
      read: source.adapter.reviewChanges,
    };
  }

  function connectionGrants(grant: StoredGrant) {
    const { scope, projectId } = grant.request;

    if (!scope.connector) changed();

    return store.usage(grant.principal, grant.issuer).filter(({ request }) => {
      const other = request.scope;

      return (
        request.projectId === projectId &&
        other.workspaceId === scope.workspaceId &&
        other.assignmentId === scope.assignmentId &&
        other.generation === scope.generation &&
        other.accountId === scope.accountId &&
        other.organizationId === scope.organizationId &&
        other.connector?.installationId === scope.connector?.installationId &&
        other.connector?.connectionId === scope.connector?.connectionId &&
        !!connectorOperation(other.operation)
      );
    });
  }

  function disconnect(grant: StoredGrant, context: Context) {
    const { principal, owner } = requireAdmin(context, now());

    if (
      grant.principal !== principal ||
      grant.request.scope.workspaceId !== owner
    )
      changed();
    db.transaction(() => {
      for (const related of connectionGrants(grant))
        revoke(related, "Connector disconnected");
    }).immediate();
    onGrantChange?.(principal);
  }

  function connectorGrant(id: string) {
    const grant = store.find(id);

    if (
      !grant ||
      grant.state !== "active" ||
      grant.duration !== "rule" ||
      grant.expiresAt === null ||
      grant.expiresAt <= now()
    )
      return;
    const scope = scopeFor(grant.principal, grant.request);
    const operation = connectorOperation(scope.operation);

    if (
      !operation ||
      operation.pluginId !== grant.issuer ||
      !scope.rule ||
      !scope.unattended ||
      allowed(scope, "execute", grant.sessionId) !== "allowed"
    )
      return;
    const source = inspect(scope.operation);

    if (
      !sourceReady(source) ||
      source.pluginId !== grant.issuer ||
      source.artifact !== grant.artifact ||
      source.version !== grant.version ||
      source.adapter.contract !== grant.contract
    )
      return;

    const assignment = db
      .prepare<[string, string, string], { roleRevision: number }>(
        `SELECT coalesce(a.pinned_revision,p.role_revision) roleRevision
       FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
       WHERE a.id=? AND p.id=? AND p.owner=?`,
      )
      .get(scope.assignmentId, scope.profileId, scope.workspaceId);

    if (!assignment) return;

    return { grant, scope, roleRevision: assignment.roleRevision };
  }

  function watchGrant(grant: StoredGrant) {
    const scope = scopeFor(grant.principal, grant.request);

    const review =
      scope.operation === "github.reviews.read" &&
      !scope.unattended &&
      !scope.rule &&
      scope.purpose === "private-review" &&
      scope.audience === "private" &&
      grant.duration === "project";

    const draft =
      draftOperation(scope.operation) &&
      scope.purpose === "reviewed-draft" &&
      !scope.unattended &&
      !scope.rule &&
      scope.audience === "private" &&
      grant.duration === "project" &&
      store.latest(grant.principal, grant.request)?.id === grant.id;

    const target =
      review || draft ? pullTarget(scope.resourceId) : watchTarget(scope);

    if (
      !target ||
      grant.duration === "once" ||
      grant.state !== "active" ||
      (grant.expiresAt !== null && grant.expiresAt <= now()) ||
      (grant.duration === "rule"
        ? !scope.rule
        : scope.rule || !grant.expiresAt) ||
      allowed(scope, "execute", grant.sessionId) !== "allowed"
    )
      return;
    const source = inspect(scope.operation);

    if (
      !sourceReady(source) ||
      source.pluginId !== "workspace-github" ||
      source.pluginId !== grant.issuer ||
      source.version !== grant.version ||
      source.artifact !== grant.artifact ||
      source.adapter.contract !== grant.contract
    )
      return;

    const bot = db
      .prepare<[string, string], { handle: string }>(
        "SELECT handle FROM bot_profiles WHERE owner=? AND id=? AND state='active'",
      )
      .get(scope.workspaceId, scope.profileId);

    if (!bot) return;

    return {
      target,
      grant: {
        grantId: grant.id,
        grantRevision: grant.revision,
        connectionRevision: grant.connectionRevision,
        scope,
        bot: bot.handle,
        account: grant.accountLabel,
        project: scope.projectId,
        ...(draft && grant.expiresAt && { expiresAt: grant.expiresAt }),
        duration: grant.duration,
      },
    };
  }

  function watchGrants(principal: string, operation = "github.checks.read") {
    return store
      .usage(principal, "workspace-github")
      .filter((row) => row.request.scope.operation === operation)
      .flatMap((row) => watchGrant(row) ?? []);
  }

  const githubWatch: NonNullable<BotSourceDirectory["githubWatch"]> = {
    grants(principal, repo, number, operation) {
      return watchGrants(principal, operation).flatMap(({ target, grant }) =>
        target.repo === repo.toLowerCase() && target.number === number
          ? [grant]
          : [],
      );
    },
    current(grant) {
      const stored = store.find(grant.grantId);
      const live = stored && watchGrant(stored)?.grant;

      return (
        !!live &&
        live.grantRevision === grant.grantRevision &&
        live.connectionRevision === grant.connectionRevision &&
        live.duration === grant.duration &&
        isDeepStrictEqual(live.scope, grant.scope)
      );
    },
  };

  const reader: BotSourceReader = async (
    issuer,
    { grantId, grantRevision, scope, operationKey },
  ) => {
    if (mapping(scope.operation)?.pluginId !== issuer)
      throw new Error("Wrong read issuer.");

    return read(prepareRead(grantId, grantRevision, scope, operationKey));
  };

  return {
    handlers,
    supports(operation: string) {
      const source = inspect(operation);

      return (
        sourceReady(source) && source.pluginId === mapping(operation)?.pluginId
      );
    },
    connectorGrant,
    connectionGrants,
    disconnect,
    resolveJob,
    prepare,
    verifyForExecution,
    read,
    reader,
    reviewAccess,
    watchGrants,
    githubWatch,
  };
}
