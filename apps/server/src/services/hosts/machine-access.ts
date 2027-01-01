import { randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
} from "drizzle-orm";
import {
  audienceForUser,
  getEnvironment,
  getHost,
  getProject,
  getProjectSourceByHost,
  getThread,
  machineAccessDecisions as decisions,
  machineCommandSessions as sessions,
  type TerminalSessionRow,
} from "@omnyo/db";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  MACHINE_ACCESS_REQUEST_HEADER,
  redactCredentialText,
} from "@omnyo/domain";
import type {
  CrossProjectCommandsChange,
  MachineAccessAutomatic,
  MachineAccessRequest,
  MachineAccessGrant,
  MachineAccessState,
  MachineAccessEvent,
} from "@omnyo/server-contract";
import type { Context } from "hono";
import { getRequestCallerSurface } from "../../caller-surface.js";
import { ApiError } from "../../errors.js";
import {
  assertHostAllowedForCaller,
  getCallerHostScope,
  getRequestAuthSource,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
  isWorkspaceOwner,
} from "../../request-context.js";
import type { AppDeps } from "../../types.js";
import { requirePublicThreadEnvironment } from "../lib/entity-lookup.js";
import {
  activeAgentAutomation,
  listAgentAutomations,
} from "../plugins/active-agent-automation.js";
import { verifiedHostSession } from "../threads/thread-host-admission.js";
import { runWithCallerHostScope } from "./caller-host-scope.js";

type Capability = MachineAccessRequest["capability"];

type Choice = Exclude<MachineAccessEvent["decision"], "expired" | "revoke">;

type Decision = typeof decisions.$inferSelect;

type Automation = MachineAccessState["automations"][number];

type Subject = Pick<
  Decision,
  "ownerId" | "threadId" | "projectId" | "sourceHostId" | "targetHostId"
> & { capability: Capability } & (
    | { kind: "interactive"; automaticEligible: boolean }
    | {
        kind: "automation";
        automationId: string;
        fingerprint: string;
        runId: string | null;
      }
  );

type Access = { threadId: string; decisionId: string; runId: string | null };

type Pending = {
  subject: Subject;
  request: MachineAccessRequest;
  settle: (result: Choice | "expired" | "machine") => void;
};

const byDatabase = new WeakMap<AppDeps["db"], Map<string, Pending>>();

function notifyOwner(deps: AppDeps, ownerId: string) {
  deps.hub.notifySystem(["machine-access-changed"], audienceForUser(ownerId));
}

function pendingFor({ db }: AppDeps) {
  let pending = byDatabase.get(db);

  if (!pending) {
    pending = new Map();
    byDatabase.set(db, pending);
  }

  return pending;
}

function availableHost(
  deps: Pick<AppDeps, "db" | "hub">,
  ownerId: string,
  hostId: string,
) {
  const host = getHost(deps.db, hostId);

  return host?.ownerUserId === ownerId &&
    host.phase === "active" &&
    host.destroyedAt === null &&
    host.executionEnabled === 1 &&
    host.availability === "available" &&
    host.maxPermissionMode === "full" &&
    !verifiedHostSession(deps.db, hostId, deps.hub)
    ? host
    : null;
}

function eligibleTarget(
  deps: Pick<AppDeps, "db" | "hub">,
  subject: Pick<
    Subject,
    "ownerId" | "sourceHostId" | "targetHostId" | "projectId"
  >,
) {
  const { ownerId, sourceHostId, targetHostId, projectId } = subject;
  const project = getProject(deps.db, projectId);

  return (
    project?.ownerUserId === ownerId &&
    project.deletedAt === null &&
    sourceHostId !== targetHostId &&
    availableHost(deps, ownerId, sourceHostId) &&
    availableHost(deps, ownerId, targetHostId)
  );
}

function resolveSubject(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  targetHostId: string,
  capability: Capability,
): Subject | null {
  const scope = getCallerHostScope(context);
  const threadId = getVerifiedCallerThreadId(context)?.trim();
  const auth = getRequestAuthSource(context);
  const spawn = capability === "spawn";

  const isOwnerMachineThread =
    scope?.source === "machine" &&
    (auth === "gate-machine" || auth === "daemon-machine") &&
    getRequestCallerSurface(context) === "agent" &&
    isWorkspaceOwner(getRequestPrincipal(context));

  const isLocalOwnerThread =
    scope?.source === "thread" && auth === "local-owner";

  if (
    !scope ||
    !threadId ||
    scope.allowedHostIds.has(targetHostId) ||
    (spawn
      ? !isOwnerMachineThread
      : !isLocalOwnerThread && !isOwnerMachineThread) ||
    context.req.header(INBOX_CALLER_AUTOMATION_HEADER) ||
    context.req.header(INBOX_CALLER_AUTOMATION_RUN_HEADER)
  )
    return null;

  if (!getThread(deps.db, threadId)?.environmentId) return null;
  const ownerId = getRequestPrincipal(context).userId;

  const { thread, environment } = requirePublicThreadEnvironment(
    deps.db,
    threadId,
    ownerId,
  );

  if (
    thread.ownerUserId !== ownerId ||
    thread.archivedAt !== null ||
    environment.status !== "ready" ||
    !scope.allowedHostIds.has(environment.hostId)
  )
    return null;
  const run = activeAgentAutomation(deps, threadId);

  if (
    run === "unavailable" ||
    (spawn &&
      (run || thread.visibility !== "visible" || thread.status !== "active"))
  )
    return null;

  const scopeIds = {
    ownerId,
    projectId: thread.projectId,
    sourceHostId: environment.hostId,
    targetHostId,
  };

  const target = eligibleTarget(deps, scopeIds);

  if (!target) return null;

  return {
    ...scopeIds,
    threadId,
    capability,
    ...(run
      ? {
          kind: "automation",
          automationId: run.automationId,
          runId: run.runId,
          fingerprint: run.fingerprint,
        }
      : {
          kind: "interactive",
          automaticEligible:
            thread.visibility === "visible" && target.type === "persistent",
        }),
  };
}

function key(subject: Subject, scope: MachineAccessGrant["scope"]) {
  const prefix = [
    subject.ownerId,
    subject.sourceHostId,
    subject.targetHostId,
    subject.projectId,
    subject.capability,
    scope,
  ];

  if (subject.kind === "automation")
    return JSON.stringify([
      ...prefix,
      subject.automationId,
      subject.fingerprint,
    ]);

  return JSON.stringify(
    scope === "chat" ? [...prefix, subject.threadId] : prefix,
  );
}

function machineKey(ownerId: string, targetHostId: string | null) {
  return JSON.stringify(["machine", ownerId, targetHostId]);
}

function automaticKeys(subject: Subject) {
  if (
    subject.kind !== "interactive" ||
    !subject.automaticEligible ||
    !(
      subject.capability === "command" ||
      subject.capability === "read" ||
      subject.capability === "write" ||
      subject.capability === "inspect" ||
      subject.capability === "spawn"
    )
  )
    return [];

  return [
    machineKey(subject.ownerId, subject.targetHostId),
    machineKey(subject.ownerId, null),
  ];
}

/** Bind commands to the narrowest grant so disabling a broader one preserves access. */
function keys(subject: Subject) {
  return subject.kind === "automation"
    ? [key(subject, "automation")]
    : [
        key(subject, "chat"),
        key(subject, "project"),
        ...automaticKeys(subject),
      ];
}

function findGrant(deps: AppDeps, subject: Subject) {
  const candidates = keys(subject);

  const grants = deps.db
    .select()
    .from(decisions)
    .where(
      and(isNull(decisions.revokedAt), inArray(decisions.grantKey, candidates)),
    )
    .all();

  for (const candidate of candidates) {
    const grant = grants.find((row) => row.grantKey === candidate);

    if (grant) return grant;
  }

  return undefined;
}

function record(deps: AppDeps, subject: Subject, decision: Choice | "expired") {
  const grantKey =
    decision === "chat" || decision === "project" || decision === "automation"
      ? key(subject, decision)
      : null;

  const row: Decision = {
    id: randomUUID(),
    ownerId: subject.ownerId,
    threadId: subject.threadId,
    projectId: subject.projectId,
    sourceHostId: subject.sourceHostId,
    targetHostId: subject.targetHostId,
    capability: subject.capability,
    automationId: subject.kind === "automation" ? subject.automationId : null,
    decision,
    createdAt: Date.now(),
    revokedAt: null,
    grantKey,
  };

  const existing =
    grantKey === null
      ? null
      : deps.db
          .select()
          .from(decisions)
          .where(
            and(eq(decisions.grantKey, grantKey), isNull(decisions.revokedAt)),
          )
          .get();

  if (existing) return existing;
  deps.db.insert(decisions).values(row).run();

  return row;
}

function describe<C extends Capability>(
  deps: AppDeps,
  row: Pick<
    Decision,
    "threadId" | "projectId" | "sourceHostId" | "targetHostId" | "automationId"
  > & { capability: C },
  automations: Automation[],
) {
  const {
    threadId,
    projectId,
    sourceHostId,
    targetHostId,
    automationId,
    capability,
  } = row;

  const thread = threadId ? getThread(deps.db, threadId) : null;

  return {
    threadId,
    projectId,
    sourceHostId,
    targetHostId,
    automationId,
    capability,
    threadTitle: automationId
      ? (automations.find((a) => a.automationId === automationId)?.name ??
        automationId)
      : (thread?.title ?? thread?.titleFallback ?? threadId),
    projectName: getProject(deps.db, projectId)?.name ?? projectId,
    sourceName: getHost(deps.db, sourceHostId)?.name ?? sourceHostId,
    targetName: getHost(deps.db, targetHostId)?.name ?? targetHostId,
  };
}

function stale(): never {
  throw new ApiError(
    409,
    "machine_access_changed",
    "Machine access changed. Refresh and review the current request.",
  );
}

function automationSubject(
  deps: AppDeps,
  ownerId: string,
  input: Pick<Automation, "automationId" | "sourceHostId" | "fingerprint"> & {
    targetHostId: string;
    capability: MachineAccessGrant["capability"];
  },
): Subject {
  const match = listAgentAutomations(deps).find(
    (a) =>
      a.automationId === input.automationId &&
      a.sourceHostId === input.sourceHostId &&
      a.fingerprint === input.fingerprint,
  );

  if (!match) stale();

  const subject: Subject = {
    ownerId,
    threadId: "",
    projectId: match.projectId,
    kind: "automation",
    runId: null,
    ...input,
  };

  if (!eligibleTarget(deps, subject)) stale();

  return subject;
}

function crossProjectKey(ownerId: string, targetHostId: string) {
  return JSON.stringify(["cross-project", ownerId, targetHostId]);
}

export function setCrossProjectCommands(
  deps: AppDeps,
  ownerId: string,
  change: CrossProjectCommandsChange,
) {
  const targetHostId = "targetHostId" in change ? change.targetHostId : "";

  const mode =
    "mode" in change ? change.mode : change.enabled ? "allow" : "inherit";

  const grantKey = crossProjectKey(ownerId, targetHostId);

  if (targetHostId) {
    const host = getHost(deps.db, targetHostId);

    if (
      host?.ownerUserId !== ownerId ||
      host.type !== "persistent" ||
      host.destroyedAt !== null ||
      host.phase !== "active"
    )
      stale();
  }

  deps.db.transaction((tx) => {
    const active = and(
      eq(decisions.grantKey, grantKey),
      isNull(decisions.revokedAt),
    );

    const previous = tx.select().from(decisions).where(active).get();

    const decision =
      mode === "inherit" ? "revoke" : mode === "allow" ? "machine" : "deny";

    if ((previous?.decision ?? "revoke") === decision) return;
    const now = Date.now();

    if (previous)
      tx.update(decisions).set({ revokedAt: now }).where(active).run();
    tx.insert(decisions)
      .values({
        id: randomUUID(),
        ownerId,
        targetHostId,
        sourceHostId: "",
        projectId: "",
        threadId: "",
        automationId: null,
        capability: "cross-project",
        decision,
        createdAt: now,
        grantKey: decision === "revoke" ? null : grantKey,
        revokedAt: decision === "revoke" ? now : null,
      })
      .run();
  });
  notifyOwner(deps, ownerId);
}

function crossProjectGrant(
  deps: Pick<AppDeps, "db">,
  subject: Subject,
  projectId: string,
) {
  const { ownerId, targetHostId } = subject;

  if (
    subject.kind !== "interactive" ||
    !subject.automaticEligible ||
    subject.capability !== "command" ||
    subject.projectId === projectId
  )
    return null;
  const project = getProject(deps.db, projectId);

  if (
    project?.ownerUserId !== ownerId ||
    project.deletedAt !== null ||
    !getProjectSourceByHost(deps.db, projectId, targetHostId)
  )
    return null;

  const rules = deps.db
    .select()
    .from(decisions)
    .where(
      and(
        inArray(decisions.grantKey, [
          crossProjectKey(ownerId, targetHostId),
          crossProjectKey(ownerId, ""),
        ]),
        isNull(decisions.revokedAt),
      ),
    )
    .all();

  const effective =
    rules.find((r) => r.targetHostId === targetHostId) ?? rules[0];

  return effective?.decision === "machine" ? effective : null;
}

export function authorizeAutomaticAccess(
  deps: AppDeps,
  ownerId: string,
  input: MachineAccessAutomatic,
) {
  const targetHostId = "allMachines" in input ? null : input.targetHostId;

  if (
    targetHostId !== null &&
    availableHost(deps, ownerId, targetHostId)?.type !== "persistent"
  )
    stale();
  const grantKey = machineKey(ownerId, targetHostId);
  deps.db
    .insert(decisions)
    .values({
      id: randomUUID(),
      ownerId,
      // INVARIANT: Unscoped IDs use the empty string. Only the grant key authorizes access.
      targetHostId: targetHostId ?? "",
      grantKey,
      sourceHostId: "",
      projectId: "",
      threadId: "",
      automationId: null,
      decision: "machine",
      capability: "interactive",
      createdAt: Date.now(),
      revokedAt: null,
    })
    .onConflictDoNothing()
    .run();
  notifyOwner(deps, ownerId);

  for (const pending of pendingFor(deps).values()) {
    if (automaticKeys(pending.subject).includes(grantKey))
      pending.settle("machine");
  }
}

export function authorizeAutomation(
  deps: AppDeps,
  ownerId: string,
  input: Parameters<typeof automationSubject>[2],
) {
  const subject = automationSubject(deps, ownerId, input);
  record(deps, subject, "automation");
  notifyOwner(deps, ownerId);

  for (const pending of pendingFor(deps).values()) {
    if (
      pending.subject.kind === "automation" &&
      key(pending.subject, "automation") === key(subject, "automation")
    )
      pending.settle("automation");
  }
}

export function machineAccessState(
  deps: AppDeps,
  ownerId: string,
  pendingOnly: boolean,
): MachineAccessState {
  const state: MachineAccessState = {
    requests: [],
    grants: [],
    audit: [],
    automations: [],
  };

  for (const pending of pendingFor(deps).values()) {
    if (pending.subject.ownerId === ownerId)
      state.requests.push(pending.request);
  }

  if (pendingOnly) return state;
  state.globalAutomatic = { grantId: null, audit: [] };
  state.crossProject = { enabled: false, overrides: [] };
  state.automatic = [];
  state.automaticAudit = [];
  state.automations = listAgentAutomations(deps).filter(
    (a) =>
      getProject(deps.db, a.projectId)?.ownerUserId === ownerId &&
      getHost(deps.db, a.sourceHostId)?.ownerUserId === ownerId,
  );
  const owned = eq(decisions.ownerId, ownerId);

  const grants = deps.db
    .select()
    .from(decisions)
    .where(
      and(owned, isNotNull(decisions.grantKey), isNull(decisions.revokedAt)),
    )
    .all();

  for (const row of grants) {
    const { capability } = row;

    if (capability === "cross-project") {
      const enabled = row.decision === "machine";

      if (row.targetHostId)
        state.crossProject.overrides.push({
          targetHostId: row.targetHostId,
          enabled,
        });
      else state.crossProject.enabled = enabled;
      continue;
    }

    if (capability === "interactive") {
      if (row.decision !== "machine") continue;

      if (row.grantKey === machineKey(ownerId, null))
        state.globalAutomatic.grantId = row.id;
      else
        state.automatic.push({
          id: row.id,
          targetHostId: row.targetHostId,
          createdAt: row.createdAt,
        });
      continue;
    }

    if (
      row.decision !== "chat" &&
      row.decision !== "project" &&
      row.decision !== "automation"
    )
      continue;

    if (
      row.decision === "automation" &&
      !state.automations.some(
        (a) =>
          a.automationId === row.automationId &&
          a.sourceHostId === row.sourceHostId &&
          key(
            {
              ...row,
              capability,
              kind: "automation",
              automationId: a.automationId,
              fingerprint: a.fingerprint,
              runId: null,
            },
            "automation",
          ) === row.grantKey,
      )
    )
      continue;
    state.grants.push({
      id: row.id,
      createdAt: row.createdAt,
      scope: row.decision,
      ...describe(deps, { ...row, capability }, state.automations),
    });
  }

  for (const row of deps.db
    .select()
    .from(decisions)
    .where(and(owned, ne(decisions.capability, "cross-project")))
    .orderBy(desc(decisions.createdAt))
    .limit(50)
    .all()) {
    if (row.capability === "interactive") {
      const event = {
        id: row.id,
        createdAt: row.createdAt,
        enabled: row.decision === "machine",
      };

      if (row.targetHostId === "") state.globalAutomatic.audit.push(event);
      else
        state.automaticAudit.push({
          ...event,
          targetHostId: row.targetHostId,
          targetName:
            getHost(deps.db, row.targetHostId)?.name ?? row.targetHostId,
        });
      continue;
    }

    if (row.decision === "machine" || row.capability === "cross-project")
      continue;
    state.audit.push({
      id: row.id,
      createdAt: row.createdAt,
      decision: row.decision,
      ...describe(
        deps,
        { ...row, capability: row.capability },
        state.automations,
      ),
    });
  }

  return state;
}

export function revokeMachineAccess(
  deps: AppDeps,
  ownerId: string,
  id: string,
) {
  const now = Date.now();
  deps.db.transaction((tx) => {
    const row = tx
      .update(decisions)
      .set({ revokedAt: now })
      .where(
        and(
          eq(decisions.id, id),
          ne(decisions.capability, "cross-project"),
          eq(decisions.ownerId, ownerId),
          isNotNull(decisions.grantKey),
          isNull(decisions.revokedAt),
        ),
      )
      .returning()
      .get();

    if (!row) stale();
    tx.insert(decisions)
      .values({
        ...row,
        id: randomUUID(),
        decision: "revoke",
        grantKey: null,
        createdAt: now,
      })
      .run();
  });
  notifyOwner(deps, ownerId);
}

export function decideMachineAccess(
  deps: AppDeps,
  ownerId: string,
  id: string,
  decision: Choice,
) {
  const pending = pendingFor(deps).get(id);

  if (
    !pending ||
    pending.subject.ownerId !== ownerId ||
    pending.request.expiresAt <= Date.now()
  )
    stale();

  if (pending.subject.capability === "spawn") {
    if (
      decision !== "deny" &&
      decision !== "once" &&
      decision !== "chat" &&
      decision !== "project"
    )
      stale();
    pending.settle(decision);

    return;
  }

  if (
    decision !== "deny" &&
    (pending.subject.kind === "automation") !== (decision === "automation")
  )
    stale();

  if (decision === "automation" && pending.subject.kind === "automation") {
    const {
      automationId,
      fingerprint,
      sourceHostId,
      targetHostId,
      capability,
    } = pending.subject;

    authorizeAutomation(deps, ownerId, {
      automationId,
      fingerprint,
      sourceHostId,
      targetHostId,
      capability,
    });

    return;
  }

  pending.settle(decision);
}

function waitForDecision(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  subject: Subject,
  detail: string,
  stillCurrent?: () => boolean,
): Promise<Decision> {
  const pending = pendingFor(deps);
  const signal = context.req.raw.signal;
  const automated = subject.kind === "automation";

  const required = () =>
    new ApiError(
      403,
      "machine_access_required",
      "An owner must approve this automation in Settings → Machines before its next run.",
    );

  if (
    automated &&
    [...pending.values()].some(
      (p) =>
        p.subject.kind === "automation" &&
        key(p.subject, "automation") === key(subject, "automation"),
    )
  )
    throw required();

  if (pending.size >= 100 || detail.length > 32768 || signal.aborted)
    throw new ApiError(
      403,
      "machine_access_unavailable",
      "Cannot request machine access for this operation.",
    );
  const createdAt = Date.now();
  const id = randomUUID();
  const ttl = (automated ? 24 : 1) * 60 * 60_000;

  const request: MachineAccessRequest = {
    id,
    createdAt,
    expiresAt: createdAt + ttl,
    ...describe(
      deps,
      { ...subject, automationId: automated ? subject.automationId : null },
      automated ? listAgentAutomations(deps) : [],
    ),
    detail: redactCredentialText(detail),
  };

  if (automated) {
    const timer = setTimeout(() => settle("expired"), ttl);
    timer.unref();

    function settle(result: Choice | "expired" | "machine") {
      if (!pending.delete(id)) return;
      clearTimeout(timer);

      if (result === "deny") record(deps, subject, result);

      if (result !== "automation") notifyOwner(deps, subject.ownerId);
    }

    pending.set(id, { subject, request, settle });
    notifyOwner(deps, subject.ownerId);
    throw required();
  }

  return new Promise((resolve, reject) => {
    const cancel = () => settle("expired");
    const timer = setTimeout(cancel, ttl);
    timer.unref();

    function settle(result: Choice | "expired" | "machine") {
      if (!pending.delete(id)) return;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);

      try {
        if (
          result === "deny" ||
          result === "expired" ||
          signal.aborted ||
          Date.now() >= request.expiresAt
        ) {
          const reason = result === "deny" ? "deny" : "expired";
          record(deps, subject, reason);
          reject(
            new ApiError(
              403,
              reason === "deny"
                ? "machine_access_denied"
                : "machine_access_expired",
              reason === "deny"
                ? "The owner denied machine access."
                : "The machine access request expired.",
            ),
          );

          return;
        }

        const current = resolveSubject(
          context,
          deps,
          subject.targetHostId,
          subject.capability,
        );

        if (
          !current ||
          current.kind !== "interactive" ||
          key(current, "chat") !== key(subject, "chat") ||
          stillCurrent?.() === false
        )
          stale();

        if (result === "machine") {
          const grant = findGrant(deps, current);

          if (!grant || !automaticKeys(current).length) stale();
          resolve(grant);
        } else resolve(record(deps, current, result));
      } catch (error) {
        reject(error);

        if (result !== "expired" && result !== "machine") throw error;
      } finally {
        notifyOwner(deps, subject.ownerId);
      }
    }

    pending.set(id, { subject, request, settle });
    signal.addEventListener("abort", cancel, { once: true });
    notifyOwner(deps, subject.ownerId);
  });
}

/** Consult saved grants (including Automatic Access) before waiting for owner approval. */
export async function approveChildLaunch(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  targetHostId: string,
  detail: string,
  stillCurrent: () => boolean,
) {
  const subject = resolveSubject(context, deps, targetHostId, "spawn");

  if (!subject || subject.kind !== "interactive") return false;

  if (findGrant(deps, subject)) return true;

  if (context.req.header(MACHINE_ACCESS_REQUEST_HEADER) !== "1") return false;

  const row = await waitForDecision(
    context,
    deps,
    subject,
    detail,
    stillCurrent,
  );

  return (
    row.decision === "once" ||
    row.decision === "chat" ||
    row.decision === "project" ||
    row.decision === "machine"
  );
}

/** Worker handoffs must never turn a missing grant into a permission prompt. */
export function resolveInteractiveCommandSubject(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  targetHostId: string,
) {
  const subject = resolveSubject(context, deps, targetHostId, "command");

  if (subject?.kind !== "interactive") return null;

  return {
    threadId: subject.threadId,
    ownerId: subject.ownerId,
    projectId: subject.projectId,
    sourceHostId: subject.sourceHostId,
    targetHostId: subject.targetHostId,
  };
}

export function isInteractiveCommandTargetEligible(
  deps: Pick<AppDeps, "db" | "hub">,
  ids: {
    ownerId: string;
    projectId: string;
    sourceHostId: string;
    targetHostId: string;
  },
  threadId: string,
): boolean {
  return (
    Boolean(eligibleTarget(deps, ids)) &&
    activeAgentAutomation(deps, threadId) === null
  );
}

export function existingMachineCommand(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  targetHostId: string,
): Access | null {
  const subject = resolveSubject(context, deps, targetHostId, "command");

  if (subject?.kind !== "interactive") return null;
  const grant = findGrant(deps, subject);

  return grant
    ? { threadId: subject.threadId, decisionId: grant.id, runId: null }
    : null;
}

export async function requestMachineAccess(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  targetHostId: string,
  capability: MachineAccessGrant["capability"],
  detail: string,
  workspace?: { id: string; projectId: string; path: string },
): Promise<Access | null> {
  const scope = getCallerHostScope(context);

  if (!scope || scope.allowedHostIds.has(targetHostId)) return null;
  const subject = resolveSubject(context, deps, targetHostId, capability);

  if (!subject || (workspace && subject.kind !== "interactive")) return null;

  if (workspace && subject.projectId !== workspace.projectId) {
    const grant = crossProjectGrant(deps, subject, workspace.projectId);

    return grant
      ? { threadId: subject.threadId, decisionId: grant.id, runId: null }
      : null;
  }

  let row = findGrant(deps, subject);

  if (!row) {
    if (context.req.header(MACHINE_ACCESS_REQUEST_HEADER) !== "1") return null;
    row = await waitForDecision(context, deps, subject, detail, () => {
      if (!workspace) return true;
      const current = getEnvironment(deps.db, workspace.id);

      return (
        current?.projectId === workspace.projectId &&
        current.hostId === targetHostId &&
        current.path === workspace.path &&
        current.status === "ready"
      );
    });
  }

  return {
    threadId: subject.threadId,
    decisionId: row.id,
    runId: subject.kind === "automation" ? subject.runId : null,
  };
}

export async function withMachineAccess<T>(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  hostId: string,
  capability: MachineAccessGrant["capability"],
  action: string,
  detail: string,
  run: () => Promise<T>,
): Promise<T> {
  const access = await requestMachineAccess(
    context,
    deps,
    hostId,
    capability,
    detail,
  );

  if (!access) {
    assertHostAllowedForCaller(context, hostId, action);

    return run();
  }

  return runWithCallerHostScope(
    { source: "thread", allowedHostIds: new Set([hostId]) },
    run,
  );
}

export function bindMachineCommand(
  deps: AppDeps,
  terminalId: string,
  access: Access,
) {
  deps.db
    .insert(sessions)
    .values({ terminalId, decisionId: access.decisionId, runId: access.runId })
    .run();
}

export function canReadMachineCommand(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
  session: TerminalSessionRow,
) {
  const subject = resolveSubject(context, deps, session.hostId, "command");

  if (!subject || subject.threadId !== session.threadId) return false;

  return readBoundMachineCommand(deps, session, subject);
}

export function canReadInteractiveCommand(
  deps: Pick<AppDeps, "db" | "hub">,
  session: TerminalSessionRow,
  thread: {
    id: string;
    projectId: string;
    ownerUserId: string;
    visibility: string;
  },
  sourceHostId: string,
) {
  const ids = {
    ownerId: thread.ownerUserId,
    sourceHostId,
    targetHostId: session.hostId,
    projectId: thread.projectId,
  };

  const target = eligibleTarget(deps, ids);

  if (!target || activeAgentAutomation(deps, thread.id) !== null) return false;

  return readBoundMachineCommand(deps, session, {
    ...ids,
    threadId: thread.id,
    capability: "command",
    kind: "interactive",
    automaticEligible:
      thread.visibility === "visible" && target.type === "persistent",
  });
}

function readBoundMachineCommand(
  deps: Pick<AppDeps, "db">,
  session: TerminalSessionRow,
  subject: Subject,
) {
  const binding = deps.db
    .select({ row: decisions, runId: sessions.runId })
    .from(sessions)
    .innerJoin(decisions, eq(sessions.decisionId, decisions.id))
    .where(eq(sessions.terminalId, session.id))
    .get();

  if (
    !binding ||
    binding.row.revokedAt !== null ||
    binding.runId !== (subject.kind === "automation" ? subject.runId : null)
  )
    return false;

  if (binding.row.capability === "cross-project") {
    if (
      !session.environmentId ||
      !session.singleCommand ||
      session.threadId !== subject.threadId
    )
      return false;
    const environment = getEnvironment(deps.db, session.environmentId);

    if (
      environment?.status !== "ready" ||
      environment.hostId !== session.hostId ||
      environment.path !== session.initialCwd ||
      crossProjectGrant(deps, subject, environment.projectId)?.id !==
        binding.row.id
    )
      return false;

    if (!binding.row.targetHostId) {
      const blocked = deps.db
        .select({ id: decisions.id })
        .from(decisions)
        .where(
          and(
            eq(
              decisions.grantKey,
              crossProjectKey(subject.ownerId, session.hostId),
            ),
            eq(decisions.decision, "deny"),
            gte(decisions.createdAt, session.createdAt),
          ),
        )
        .get();

      if (blocked) return false;
    }

    return true;
  }

  return binding.row.decision === "once"
    ? subject.kind === "interactive" &&
        binding.row.sourceHostId === subject.sourceHostId &&
        binding.row.projectId === subject.projectId &&
        binding.row.ownerId === subject.ownerId
    : binding.row.grantKey !== null &&
        keys(subject).includes(binding.row.grantKey);
}
