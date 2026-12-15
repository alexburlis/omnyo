import {
  beginTeamMemberRemoval,
  completeTeamMemberRemoval,
  ensureLocalOwnerTeamMember,
  getTeamMember,
  getTeamMemberRemoval,
  getWorkspaceSettings,
  listHosts,
  listTeamMembers,
  listPendingTeamMemberRemovals,
  LOCAL_OWNER_USER_ID,
  syncRelayTeamRoster,
  updateTeamMemberSelf,
  upsertTeamMember,
  upsertWorkspaceName,
  userHasExecutionHost,
  type TeamMemberRow,
} from "@omnyo/db";
import {
  publicApiRoutes,
  teamRoleSchema,
  typedRoutes,
  type CreateTeamInviteResponse,
  type PublicApiSchema,
  type TeamInviteSummary,
  type TeamMemberSummary,
  type TeamMeResponse,
  type TeamMembersResponse,
  type TeamMemberRemovalResponse,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import { z } from "zod";
import { ApiError } from "../errors.js";
import {
  assertNotThreadCaller,
  assertNotMachineGate,
  getRequestPrincipal,
  requireOwnerRole,
  requireWorkspaceManager,
  canManageMembers,
  canRemoveTeamMember,
  isWorkspaceOwner,
  type RequestPrincipal,
} from "../request-context.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import type { ServerAppDeps } from "../types.js";
import { disconnectTeamMemberSockets } from "../services/team/member-sockets.js";

const CONNECT_PLUGIN_SOURCE = "builtin:connect";

const relayTeamSnapshotSchema = z.object({
  serverId: z.string(),
  subdomain: z.string(),
  members: z.array(
    z.object({
      userId: z.string(),
      role: teamRoleSchema,
      membershipGeneration: z.number().int().nonnegative().optional(),
      githubLogin: z.string().nullable(),
      displayName: z.string(),
      handle: z.string(),
      avatarUrl: z.string().nullable(),
      joinedAt: z.number(),
    }),
  ),
  invites: z.array(
    z.object({
      id: z.string(),
      expectedGithubLogin: z.string().nullable(),
      expectedEmail: z.string().nullable().optional(),
      role: z.enum(["admin", "member"]).optional(),
      deliveryStatus: z
        .enum(["not-requested", "pending", "sent", "failed"])
        .optional(),
      note: z.string().nullable(),
      createdAt: z.number(),
      expiresAt: z.number(),
      acceptedByUserId: z.string().nullable(),
      acceptedAt: z.number().nullable(),
      revokedAt: z.number().nullable(),
    }),
  ),
});

const relayInviteRecordSchema = z.object({
  id: z.string(),
  code: z.string(),
  inviteUrl: z.string(),
  expiresAt: z.number(),
  expectedGithubLogin: z.string().nullable(),
  expectedEmail: z.string().nullable().optional(),
  role: z.enum(["admin", "member"]).optional(),
  deliveryStatus: z
    .enum(["not-requested", "pending", "sent", "failed"])
    .optional(),
  note: z.string().nullable(),
});

const relayCreateInviteResponseSchema = z.union([
  z.object({
    ok: z.literal(true).optional(),
    invite: relayInviteRecordSchema,
  }),
  relayInviteRecordSchema,
]);

const relayMobileCodeResponseSchema = z.object({
  code: z.string(),
  expiresAt: z.number().optional(),
  expiresInMs: z.number().optional(),
  serverUrl: z.string(),
});

function findConnectPlugin(plugins: PluginService) {
  return (
    plugins.list().find((plugin) => plugin.source === CONNECT_PLUGIN_SOURCE) ??
    plugins.list().find((plugin) => plugin.id === "connect")
  );
}

async function invokeConnectRpc(
  plugins: PluginService,
  method: string,
  input: unknown,
  callerUser: RequestPrincipal | null,
): Promise<unknown> {
  const connectPlugin = findConnectPlugin(plugins);

  if (connectPlugin === undefined) {
    throw new ApiError(
      503,
      "connect_unavailable",
      "Omnyo connect must be enabled to manage remote team memberships.",
    );
  }

  const lookup = plugins.getRpcHandler(connectPlugin.id, method);

  if (lookup.outcome !== "found") {
    throw new ApiError(
      503,
      "connect_unavailable",
      "Omnyo connect is not running.",
    );
  }

  const outcome = await plugins.invokeRpcHandler(
    lookup.owner,
    method,
    lookup.value,
    input,
    method === "teamRelay"
      ? { kind: "plugin", pluginId: "__omnyo_core_team__" }
      : { kind: "client" },
    null,
    callerUser,
  );

  if (!outcome.ok) {
    throw new ApiError(
      502,
      "connect_rpc_failed",
      outcome.error.message || "Omnyo connect request failed",
    );
  }

  return outcome.result;
}

async function callConnectTeamRelay(
  deps: ServerAppDeps,
  plugins: PluginService,
  args: {
    method: "GET" | "POST";
    path: `/api/connect/team/${string}`;
    body?: unknown;
  },
  callerUser: RequestPrincipal,
): Promise<{ status: number; body: unknown }> {
  let request = args;

  if (args.method === "POST") {
    let actorUserId =
      callerUser.relayUserId ??
      (isWorkspaceOwner(callerUser)
        ? getTeamMember(deps.db, LOCAL_OWNER_USER_ID)?.relayUserId
        : callerUser.userId);

    if (!actorUserId || actorUserId === LOCAL_OWNER_USER_ID) {
      const snapshot = await callConnectTeamRelay(
        deps,
        plugins,
        { method: "GET", path: "/api/connect/team/members" },
        callerUser,
      );

      const parsedSnapshot = relayTeamSnapshotSchema.safeParse(snapshot.body);

      const owners = parsedSnapshot.success
        ? parsedSnapshot.data.members.filter(
            (member) =>
              member.role === "owner" && member.userId !== LOCAL_OWNER_USER_ID,
          )
        : [];

      if (
        snapshot.status < 200 ||
        snapshot.status >= 300 ||
        owners.length !== 1
      ) {
        throw new ApiError(
          502,
          "team_identity_unavailable",
          "Could not verify the workspace owner's relay identity.",
        );
      }

      actorUserId = owners[0].userId;
      ensureLocalOwnerTeamMember(deps.db, { relayUserId: actorUserId });
    }

    request = {
      ...args,
      body: {
        ...z.record(z.string(), z.unknown()).parse(args.body ?? {}),
        actorUserId,
      },
    };
  }

  const result = await invokeConnectRpc(
    plugins,
    "teamRelay",
    request,
    callerUser,
  );

  const parsed = z
    .object({ status: z.number().int(), body: z.unknown() })
    .safeParse(result);

  if (!parsed.success) {
    throw new ApiError(
      502,
      "connect_relay_error",
      "Unexpected response from Omnyo connect relay bridge.",
    );
  }

  return parsed.data;
}

async function withTeamRelayTimeout<T>(
  operation: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ApiError(
                502,
                "team_relay_timeout",
                "Relay team request timed out.",
              ),
            ),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const TEAM_ME_INITIAL_SYNC_TIMEOUT_MS = 1_500;

const TEAM_ME_SYNC_INTERVAL_MS = 15_000;

function raceWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve();
    }, timeoutMs);

    void promise.finally(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    });
  });
}

async function isConnectPaired(plugins: PluginService): Promise<boolean> {
  try {
    const connectPlugin = findConnectPlugin(plugins);

    if (connectPlugin === undefined) return false;

    const pairingLookup = plugins.getRpcHandler(
      connectPlugin.id,
      "pairingStatus",
    );

    const lookup =
      pairingLookup.outcome === "found"
        ? {
            method: "pairingStatus",
            owner: pairingLookup.owner,
            value: pairingLookup.value,
            caller: {
              kind: "plugin",
              pluginId: "__omnyo_core_team__",
            } as const,
          }
        : (() => {
            const statusLookup = plugins.getRpcHandler(
              connectPlugin.id,
              "status",
            );

            return statusLookup.outcome === "found"
              ? {
                  method: "status",
                  owner: statusLookup.owner,
                  value: statusLookup.value,
                  caller: { kind: "client" } as const,
                }
              : null;
          })();

    if (lookup === null) return false;

    const result = await plugins.invokeRpcHandler(
      lookup.owner,
      lookup.method,
      lookup.value,
      null,
      lookup.caller,
      null,
      null,
    );

    if (
      !result.ok ||
      result.result === null ||
      typeof result.result !== "object"
    ) {
      return false;
    }

    return "paired" in result.result && result.result.paired === true;
  } catch {
    return false;
  }
}

function relayErrorMessage(body: unknown, fallback: string): string {
  if (body !== null && typeof body === "object") {
    if ("message" in body && typeof body.message === "string") {
      return body.message;
    }

    if ("error" in body && typeof body.error === "string") {
      return body.error;
    }
  }

  return fallback;
}

function throwForRelayFailure(
  status: number,
  body: unknown,
  fallback: string,
): never {
  const mappedStatus =
    status === 400 || status === 403 || status === 404 || status === 409
      ? status
      : 502;

  throw new ApiError(
    mappedStatus,
    mappedStatus === 403 ? "forbidden" : "team_relay_error",
    relayErrorMessage(body, fallback),
  );
}

function toMemberSummary(row: TeamMemberRow): TeamMemberSummary {
  return {
    userId: row.userId,
    relayUserId: row.relayUserId,
    role: row.role,
    membershipGeneration: row.membershipGeneration,
    removalState:
      row.removalState === "removal_pending" ? "removal_pending" : "active",
    githubLogin: row.githubLogin,
    displayName: row.displayName,
    handle: row.handle,
    avatarUrl: row.avatarUrl,
    joinedAt: row.createdAt,
    onboardingCompletedAt: row.onboardingCompletedAt,
  };
}

async function syncSnapshotFromRelay(
  deps: ServerAppDeps,
  plugins: PluginService,
  snapshot: z.infer<typeof relayTeamSnapshotSchema>,
  revision: number,
): Promise<{
  rows: TeamMemberRow[];
  members: TeamMemberSummary[];
  invites: TeamInviteSummary[];
}> {
  const assertCurrentSnapshot = () => {
    if ((teamMembershipRevision.get(deps.db) ?? 0) !== revision) {
      throw new ApiError(
        409,
        "membership_changed",
        "Team membership changed while syncing. Refresh the team.",
      );
    }
  };

  assertCurrentSnapshot();

  const relayMembers = new Map(
    snapshot.members.map((member) => [member.userId, member]),
  );

  const previous = [
    ...listTeamMembers(deps.db),
    ...listPendingTeamMemberRemovals(deps.db),
  ];

  await Promise.all(
    previous
      .filter((member) => member.userId !== LOCAL_OWNER_USER_ID)
      .map(async (member) => {
        const remote = relayMembers.get(member.relayUserId ?? member.userId);

        const remoteGeneration =
          remote?.membershipGeneration ?? remote?.joinedAt;

        if (
          remote === undefined ||
          (remoteGeneration !== undefined &&
            remoteGeneration > member.membershipGeneration)
        ) {
          const removal = beginTeamMemberRemoval(deps.db, member.userId);

          if (
            removal &&
            (await revokeLocalMemberAccess(deps, plugins, removal, true))
          ) {
            completeTeamMemberRemoval(
              deps.db,
              removal.userId,
              removal.membershipGeneration,
            );
          }
        } else if (
          remoteGeneration === member.membershipGeneration &&
          remote.role !== member.role
        ) {
          disconnectMemberClients(deps, member.userId, "membership_changed");
        }
      }),
  );

  assertCurrentSnapshot();

  const rows = syncRelayTeamRoster(
    deps.db,
    snapshot.members.map((member) => ({
      ...member,
      membershipGeneration: member.membershipGeneration ?? member.joinedAt,
    })),
  );

  const handlesByRelayId = new Map(
    rows
      .filter((row) => row.relayUserId !== null)
      .map((row) => [row.relayUserId!, row.handle]),
  );

  const invites: TeamInviteSummary[] = snapshot.invites.map((invite) => ({
    id: invite.id,
    expectedGithubLogin: invite.expectedGithubLogin,
    expectedEmail: invite.expectedEmail ?? null,
    role: invite.role ?? "member",
    deliveryStatus: invite.deliveryStatus ?? "not-requested",
    note: invite.note,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    acceptedAt: invite.acceptedAt,
    acceptedByUserId: invite.acceptedByUserId,
    acceptedByHandle:
      invite.acceptedByUserId === null
        ? null
        : (handlesByRelayId.get(invite.acceptedByUserId) ?? null),
    revokedAt: invite.revokedAt,
    joinUrl: null,
  }));

  return {
    rows,
    members: rows.map(toMemberSummary),
    invites,
  };
}

async function reconcileAcceptedInvitesWithTeamChat(
  plugins: PluginService,
  rows: readonly TeamMemberRow[],
  invites: readonly TeamInviteSummary[],
  strict: boolean,
): Promise<void> {
  const membersByRelayId = new Map<string, TeamMemberRow>();

  for (const row of rows) {
    if (row.relayUserId) {
      membersByRelayId.set(row.relayUserId, row);
    }
  }

  const acceptances = invites
    .filter(
      (invite) => invite.acceptedByUserId !== null && invite.revokedAt === null,
    )
    .flatMap((invite) => {
      const acceptedMember = membersByRelayId.get(invite.acceptedByUserId!);

      if (!acceptedMember) {
        return [];
      }

      return [
        {
          inviteId: invite.id,
          expectedGithubLogin: invite.expectedGithubLogin,
          acceptedByUserId: acceptedMember.userId,
          acceptedByGithubLogin: acceptedMember.githubLogin,
          revokedAt: invite.revokedAt,
        },
      ];
    });

  if (acceptances.length === 0) {
    return;
  }

  const teamChatEnabled = plugins
    .list()
    .some((plugin) => plugin.id === "team-chat" && plugin.enabled);

  if (!teamChatEnabled) {
    return;
  }

  const result = await invokeInternalTeamPluginRpc(
    plugins,
    "team-chat",
    "slackImport.reconcileAcceptedInvites",
    { acceptances },
  );

  if (strict && !result.ok) {
    throw new ApiError(
      502,
      "slack_reconcile_failed",
      result.error || "Could not reconcile Slack invite claims",
    );
  }
}

type TeamRosterSyncResult = {
  members: TeamMemberSummary[];
  invites: TeamInviteSummary[];
  synced: boolean;
};

const inFlightRosterSync = new WeakMap<
  ServerAppDeps["db"],
  Promise<TeamRosterSyncResult>
>();

const teamMembershipRevision = new WeakMap<ServerAppDeps["db"], number>();

function markTeamMembershipMutation(deps: ServerAppDeps): void {
  teamMembershipRevision.set(
    deps.db,
    (teamMembershipRevision.get(deps.db) ?? 0) + 1,
  );
}

async function trySyncTeamRoster(
  deps: ServerAppDeps,
  plugins: PluginService,
  principal: RequestPrincipal,
  requireSync = false,
): Promise<TeamRosterSyncResult> {
  ensureLocalOwnerTeamMember(deps.db, {
    ...(isWorkspaceOwner(principal) && principal.relayUserId
      ? { relayUserId: principal.relayUserId }
      : {}),
  });
  let sync = inFlightRosterSync.get(deps.db);

  if (!sync) {
    const task = (async (): Promise<TeamRosterSyncResult> => {
      if (!(await isConnectPaired(plugins))) {
        throw new ApiError(
          502,
          "connect_not_paired",
          "Connect must be paired to sync team joins from the relay",
        );
      }

      const revision = teamMembershipRevision.get(deps.db) ?? 0;

      const relayResult = await callConnectTeamRelay(
        deps,
        plugins,
        {
          method: "GET",
          path: "/api/connect/team/members",
        },
        principal,
      );

      if (relayResult.status < 200 || relayResult.status >= 300) {
        throw new ApiError(
          502,
          "relay_sync_failed",
          "Could not sync team joins from the relay",
        );
      }

      const parsed = relayTeamSnapshotSchema.safeParse(relayResult.body);

      if (!parsed.success) {
        throw new ApiError(
          502,
          "relay_sync_invalid",
          "Relay returned an invalid team snapshot",
        );
      }

      const synced = await syncSnapshotFromRelay(
        deps,
        plugins,
        parsed.data,
        revision,
      );

      await reconcileAcceptedInvitesWithTeamChat(
        plugins,
        synced.rows,
        synced.invites,
        true,
      );

      return { members: synced.members, invites: synced.invites, synced: true };
    })();

    sync = task.finally(() => inFlightRosterSync.delete(deps.db));
    inFlightRosterSync.set(deps.db, sync);
  }

  try {
    const result = await sync;

    return {
      ...result,
      invites: canManageMembers(principal) ? result.invites : [],
    };
  } catch (error) {
    if (requireSync) throw error;

    return {
      members: listTeamMembers(deps.db).map(toMemberSummary),
      invites: [],
      synced: false,
    };
  }
}

function buildTeamMeResponse(
  deps: ServerAppDeps,
  plugins: PluginService,
  principal: RequestPrincipal,
  connectPaired: boolean,
): TeamMeResponse {
  const row = isWorkspaceOwner(principal)
    ? ensureLocalOwnerTeamMember(deps.db, {
        ...(principal.relayUserId
          ? { relayUserId: principal.relayUserId }
          : {}),
      })
    : (getTeamMember(deps.db, principal.userId) ??
      upsertTeamMember(deps.db, {
        userId: principal.userId,
        relayUserId: principal.relayUserId ?? principal.userId,
        role: principal.role,
        membershipGeneration: 0,
        displayName: "Member",
        handle: `member-${principal.userId.slice(0, 6)}`,
      }));

  const members = listTeamMembers(deps.db);

  const teamChatEnabled = plugins
    .list()
    .some((plugin) => plugin.id === "team-chat" && plugin.enabled);

  const hasOtherMembers = members.some(
    (entry) => entry.userId !== LOCAL_OWNER_USER_ID,
  );

  return {
    userId: row.userId,
    role: principal.role,
    relayUserId: row.relayUserId,
    displayName: row.displayName,
    handle: row.handle,
    avatarUrl: row.avatarUrl,
    githubLogin: row.githubLogin,
    onboardingCompletedAt: row.onboardingCompletedAt,
    workspaceName: getWorkspaceSettings(deps.db)?.name ?? "Team",
    hasExecutionHost: isWorkspaceOwner(principal)
      ? true
      : userHasExecutionHost(deps.db, principal.userId),
    hasTeam: hasOtherMembers || teamChatEnabled,
    connectPaired,
  };
}

async function invokeInternalTeamPluginRpc(
  plugins: PluginService,
  pluginId: string,
  method: string,
  input: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const lookup = plugins.getRpcHandler(pluginId, method);

    if (lookup.outcome !== "found") {
      return {
        ok: false,
        error: `Plugin "${pluginId}" handler "${method}" is unavailable`,
      };
    }

    const outcome = await plugins.invokeRpcHandler(
      lookup.owner,
      method,
      lookup.value,
      input,
      { kind: "plugin", pluginId: "__omnyo_core_team__" },
      null,
      null,
    );

    if (!outcome.ok) {
      return {
        ok: false,
        error:
          outcome.error.message ||
          `Plugin "${pluginId}" handler "${method}" failed`,
      };
    }

    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

const localRemovalCleanup = new WeakMap<
  ServerAppDeps["db"],
  Map<string, Promise<boolean>>
>();

function disconnectMemberClients(
  deps: ServerAppDeps,
  userId: string,
  reason: string,
): void {
  deps.hub.disconnectUser(userId, 4003, reason);
  disconnectTeamMemberSockets(deps.db, userId, reason);
}

function revokeLocalMemberAccess(
  deps: ServerAppDeps,
  plugins: PluginService,
  member: TeamMemberRow,
  prunePluginAccess: boolean,
): Promise<boolean> {
  let pending = localRemovalCleanup.get(deps.db);

  if (!pending) {
    pending = new Map();
    localRemovalCleanup.set(deps.db, pending);
  }

  const key = `${member.userId}:${member.membershipGeneration}:${prunePluginAccess}`;
  const existing = pending.get(key);

  if (existing) return existing;
  const current = getTeamMemberRemoval(deps.db, member.userId);

  if (!current || current.membershipGeneration !== member.membershipGeneration)
    return Promise.resolve(false);

  disconnectMemberClients(deps, member.userId, "membership_revoked");

  const memberHosts = listHosts(deps.db).filter(
    (host) => host.ownerUserId === member.userId,
  );

  deps.hub.disconnectHostIds(
    memberHosts.map((host) => host.id),
    4003,
    "membership_revoked",
  );

  const cleanup = Promise.allSettled([
    Promise.resolve().then(() =>
      plugins.fenceTeamBotMembership(
        member.userId,
        member.membershipGeneration,
      ),
    ),
    ...memberHosts.flatMap((host) => [
      deps.machineAuth.revokeHostEnrollKeys({ hostId: host.id }),
      deps.machineAuth.revokeHostAuthKeys({ hostId: host.id }),
    ]),
    ...[
      { pluginId: "team-chat", method: "members.prune" },
      { pluginId: "canvas", method: "members.prune" },
      { pluginId: "push-notifications", method: "pushSubscriptions.clearUser" },
    ]
      .filter(
        ({ pluginId }) =>
          prunePluginAccess &&
          plugins
            .list()
            .some(
              (plugin) =>
                plugin.id === pluginId &&
                (plugin.enabled ||
                  pluginId === "canvas" ||
                  pluginId === "team-chat"),
            ),
      )
      .map(async ({ pluginId, method }) => {
        const result = await invokeInternalTeamPluginRpc(
          plugins,
          pluginId,
          method,
          { userId: member.userId },
        );

        if (!result.ok)
          throw new Error(`Could not revoke ${pluginId} membership access`);
      }),
  ])
    .then((results) => results.every((result) => result.status === "fulfilled"))
    .finally(() => pending.delete(key));

  pending.set(key, cleanup);

  return cleanup;
}

export async function assertTeamMembershipAccess(
  deps: ServerAppDeps,
  plugins: PluginService,
  principal: RequestPrincipal,
): Promise<void> {
  const removal = getTeamMemberRemoval(deps.db, principal.userId);

  if (!removal) return;

  if (removal.removalState === "removed") {
    try {
      await withTeamRelayTimeout(() =>
        trySyncTeamRoster(deps, plugins, principal, true),
      );

      if (!getTeamMemberRemoval(deps.db, principal.userId)) return;
    } catch {}
  }

  throw new ApiError(
    403,
    "membership_revoked",
    "This team membership has been removed.",
  );
}

export function registerTeamRoutes(
  app: Hono,
  deps: ServerAppDeps,
  plugins: PluginService,
): void {
  const { get, post, put } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });

  const routes = publicApiRoutes.team;
  let lastTeamMeSyncAt = 0;
  const inFlightTeamMeSync = new Map<string, Promise<boolean>>();

  const triggerTeamMeSync = (principal: RequestPrincipal): Promise<boolean> => {
    const existingSync = inFlightTeamMeSync.get(principal.userId);

    if (existingSync) {
      return existingSync;
    }

    const syncPromise = trySyncTeamRoster(deps, plugins, principal)
      .then((result) => {
        if (result.synced) {
          deps.hub.notifySystem(["team-changed"], { kind: "all" });
        }

        return result.synced;
      })
      .finally(() => {
        inFlightTeamMeSync.delete(principal.userId);
      });

    inFlightTeamMeSync.set(principal.userId, syncPromise);

    return syncPromise;
  };

  get(routes.me, async (context) => {
    assertNotThreadCaller(context, "read team profile");
    const principal = getRequestPrincipal(context);
    const paired = await isConnectPaired(plugins);

    if (paired) {
      const existing = isWorkspaceOwner(principal)
        ? getTeamMember(deps.db, LOCAL_OWNER_USER_ID)
        : getTeamMember(deps.db, principal.userId);

      const needsProfileSync =
        existing === undefined ||
        (!isWorkspaceOwner(principal) && existing.displayName === "Member") ||
        (isWorkspaceOwner(principal) &&
          (existing.githubLogin === null || existing.displayName === "Owner"));

      const now = Date.now();

      if (needsProfileSync) {
        if (existing === undefined) {
          await raceWithTimeout(
            triggerTeamMeSync(principal),
            TEAM_ME_INITIAL_SYNC_TIMEOUT_MS,
          );
        } else if (now - lastTeamMeSyncAt >= TEAM_ME_SYNC_INTERVAL_MS) {
          lastTeamMeSyncAt = now;
          void triggerTeamMeSync(principal);
        }
      }
    }

    const me = buildTeamMeResponse(deps, plugins, principal, paired);

    context.header("x-omnyo-preload-catalog", me.role === "owner" ? "1" : "0");

    return context.json(me);
  });

  put(routes.updateMe, async (context, payload) => {
    assertNotThreadCaller(context, "update team profile");
    const principal = getRequestPrincipal(context);

    if (
      payload.handle !== undefined &&
      listTeamMembers(deps.db).some(
        (member) =>
          member.userId !== principal.userId &&
          member.handle === payload.handle,
      )
    ) {
      throw new ApiError(
        409,
        "handle_taken",
        "That @handle is already taken in this team.",
      );
    }

    const paired = await isConnectPaired(plugins);

    if (isWorkspaceOwner(principal)) {
      ensureLocalOwnerTeamMember(deps.db, {
        ...(principal.relayUserId
          ? { relayUserId: principal.relayUserId }
          : {}),
      });
    } else if (getTeamMember(deps.db, principal.userId) === undefined) {
      await trySyncTeamRoster(deps, plugins, principal);

      if (getTeamMember(deps.db, principal.userId) === undefined) {
        upsertTeamMember(deps.db, {
          userId: principal.userId,
          relayUserId: principal.relayUserId ?? principal.userId,
          role: principal.role,
          membershipGeneration: 0,
          displayName: payload.displayName ?? "Member",
          handle: payload.handle ?? `member-${principal.userId.slice(0, 6)}`,
        });
      }
    }

    const currentMember = getTeamMember(deps.db, principal.userId);

    if (
      paired &&
      currentMember !== undefined &&
      !isWorkspaceOwner(principal) &&
      (payload.displayName !== undefined || payload.handle !== undefined)
    ) {
      const relayResult = await callConnectTeamRelay(
        deps,
        plugins,
        {
          method: "POST",
          path: "/api/connect/team/profile",
          body: {
            userId: currentMember.relayUserId ?? currentMember.userId,
            ...(payload.displayName === undefined
              ? {}
              : { displayName: payload.displayName }),
            ...(payload.handle === undefined ? {} : { handle: payload.handle }),
          },
        },
        principal,
      );

      if (relayResult.status < 200 || relayResult.status >= 300) {
        throwForRelayFailure(
          relayResult.status,
          relayResult.body,
          "Could not update team profile",
        );
      }
    }

    updateTeamMemberSelf(deps.db, principal.userId, {
      ...(payload.displayName === undefined
        ? {}
        : { displayName: payload.displayName }),
      ...(payload.handle === undefined ? {} : { handle: payload.handle }),
      ...(payload.onboardingCompleted === true
        ? { onboardingCompletedAt: Date.now() }
        : {}),
    });

    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    return context.json(buildTeamMeResponse(deps, plugins, principal, paired));
  });

  get(routes.members, async (context) => {
    assertNotThreadCaller(context, "read team members");
    const requireSync = context.req.query("requireSync") === "1";

    const principal = requireSync
      ? requireWorkspaceManager(context, "sync team joins")
      : getRequestPrincipal(context);

    const { members, invites } = await trySyncTeamRoster(
      deps,
      plugins,
      principal,
      requireSync,
    );

    const response: TeamMembersResponse = {
      workspaceName: getWorkspaceSettings(deps.db)?.name ?? "Team",
      members: canManageMembers(principal)
        ? [
            ...members,
            ...listPendingTeamMemberRemovals(deps.db).map(toMemberSummary),
          ]
        : members,
      invites,
    };

    return context.json(response);
  });

  post(routes.createInvite, async (context, payload) => {
    assertNotThreadCaller(context, "create team invites");
    const principal = requireWorkspaceManager(context, "create team invites");

    if (payload.role === "admin" && !isWorkspaceOwner(principal)) {
      throw new ApiError(
        403,
        "forbidden",
        "Only the workspace owner may invite admins.",
      );
    }

    const relayResult = await callConnectTeamRelay(
      deps,
      plugins,
      {
        method: "POST",
        path: "/api/connect/team/invites",
        body: {
          ...(payload.expectedGithubLogin === undefined
            ? {}
            : { expectedGithubLogin: payload.expectedGithubLogin }),
          ...(payload.note === undefined ? {} : { note: payload.note }),
          ...(payload.expectedEmail === undefined
            ? {}
            : { expectedEmail: payload.expectedEmail }),
          role: payload.role ?? "member",
        },
      },
      principal,
    );

    if (relayResult.status < 200 || relayResult.status >= 300) {
      throwForRelayFailure(
        relayResult.status,
        relayResult.body,
        "Could not create team invite",
      );
    }

    const parsedBody = relayCreateInviteResponseSchema.parse(relayResult.body);
    const invite = "invite" in parsedBody ? parsedBody.invite : parsedBody;

    if (
      (payload.expectedEmail &&
        (invite.expectedEmail !== payload.expectedEmail ||
          invite.deliveryStatus === undefined)) ||
      (payload.role === "admin" && invite.role !== "admin")
    ) {
      throw new ApiError(
        502,
        "team_invite_invalid",
        "Relay returned an invite that does not match the requested email or role.",
      );
    }

    const teamChatPlugin = plugins
      .list()
      .find((plugin) => plugin.id === "team-chat");

    if (teamChatPlugin !== undefined && !teamChatPlugin.enabled) {
      try {
        await plugins.setEnabled("team-chat", true);
      } catch (error) {
        deps.logger.warn(
          { error },
          "Could not auto-enable team-chat plugin when creating team invite",
        );
      }
    }

    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    const response: CreateTeamInviteResponse = {
      invite: {
        id: invite.id,
        expectedGithubLogin: invite.expectedGithubLogin,
        expectedEmail: invite.expectedEmail ?? null,
        role: invite.role ?? payload.role ?? "member",
        deliveryStatus: invite.deliveryStatus ?? "not-requested",
        note: invite.note,
        createdAt: Date.now(),
        expiresAt: invite.expiresAt,
        acceptedAt: null,
        acceptedByUserId: null,
        acceptedByHandle: null,
        revokedAt: null,
        joinUrl: invite.inviteUrl,
      },
      joinUrl: invite.inviteUrl,
    };

    return context.json(response);
  });

  post(routes.revokeInvite, async (context, payload) => {
    assertNotThreadCaller(context, "revoke team invites");
    const principal = requireWorkspaceManager(context, "revoke team invites");

    const relayResult = await callConnectTeamRelay(
      deps,
      plugins,
      {
        method: "POST",
        path: "/api/connect/team/invites/revoke",
        body: { inviteId: payload.inviteId },
      },
      principal,
    );

    if (relayResult.status < 200 || relayResult.status >= 300) {
      throwForRelayFailure(
        relayResult.status,
        relayResult.body,
        "Could not revoke team invite",
      );
    }

    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    return context.json({ ok: true as const });
  });

  post(routes.updateMemberRole, async (context, payload) => {
    assertNotThreadCaller(context, "change team roles");
    assertNotMachineGate(context, "change team roles");
    const principal = requireOwnerRole(context, "change team roles");
    const member = getTeamMember(deps.db, payload.userId);

    if (!member) throw new ApiError(404, "not_found", "Team member not found");

    if (isWorkspaceOwner(member) || member.userId === LOCAL_OWNER_USER_ID) {
      throw new ApiError(
        403,
        "forbidden",
        "The workspace owner role cannot be changed.",
      );
    }

    if (
      payload.expectedMembershipGeneration !== undefined &&
      payload.expectedMembershipGeneration !== member.membershipGeneration
    ) {
      throw new ApiError(
        409,
        "membership_changed",
        "Team membership changed. Refresh the team before changing its role.",
      );
    }

    markTeamMembershipMutation(deps);

    const result = await callConnectTeamRelay(
      deps,
      plugins,
      {
        method: "POST",
        path: "/api/connect/team/members/role",
        body: {
          userId: member.relayUserId ?? member.userId,
          role: payload.role,
          expectedMembershipGeneration: member.membershipGeneration,
        },
      },
      principal,
    );

    if (result.status !== 200) {
      throwForRelayFailure(
        result.status,
        result.body,
        "Could not change member role",
      );
    }

    const changed = z
      .object({ membershipGeneration: z.number().int().nonnegative() })
      .safeParse(result.body);

    const current = getTeamMember(deps.db, member.userId);

    if (
      !changed.success ||
      changed.data.membershipGeneration !== member.membershipGeneration ||
      current?.membershipGeneration !== member.membershipGeneration
    ) {
      throw new ApiError(
        409,
        "membership_changed",
        "Team membership changed. Refresh the team before changing its role.",
      );
    }

    upsertTeamMember(deps.db, { ...current, role: payload.role });
    disconnectMemberClients(deps, member.userId, "membership_changed");
    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    return context.json({ ok: true as const });
  });

  post(routes.revokeMember, async (context, payload) => {
    assertNotThreadCaller(context, "revoke team members");
    assertNotMachineGate(context, "revoke team members");
    const principal = requireWorkspaceManager(context, "revoke team members");

    const existing =
      getTeamMember(deps.db, payload.userId) ??
      getTeamMemberRemoval(deps.db, payload.userId);

    if (payload.userId === LOCAL_OWNER_USER_ID || existing?.role === "owner") {
      throw new ApiError(
        403,
        "forbidden",
        "The workspace owner cannot be removed.",
      );
    }

    if (!existing)
      throw new ApiError(404, "not_found", "Team member not found");

    if (!canRemoveTeamMember(principal, existing)) {
      throw new ApiError(403, "forbidden", "Admins may remove members only.");
    }

    if (
      payload.expectedMembershipGeneration !== undefined &&
      (existing.membershipGeneration !== payload.expectedMembershipGeneration ||
        existing.removalState === "active")
    ) {
      throw new ApiError(
        409,
        "membership_changed",
        "The removal no longer matches this membership. Refresh the team.",
      );
    }

    if (existing.removalState === "removed") {
      return context.json({
        ok: true as const,
        removalState: "removed" as const,
        membershipGeneration: existing.membershipGeneration,
      });
    }

    markTeamMembershipMutation(deps);
    const member = existing;

    type RelayRemovalOutcome =
      | { kind: "confirmed" | "uncertain" }
      | { kind: "rejected"; status: 403 | 409; body: unknown };

    const relay = await (async (): Promise<RelayRemovalOutcome> => {
      const owner = getTeamMember(deps.db, LOCAL_OWNER_USER_ID);

      if (
        member.relayUserId === null &&
        !owner?.relayUserId &&
        findConnectPlugin(plugins) === undefined
      )
        return { kind: "confirmed" };

      try {
        const result = await withTeamRelayTimeout(() =>
          callConnectTeamRelay(
            deps,
            plugins,
            {
              method: "POST",
              path: "/api/connect/team/members/revoke",
              body: {
                userId: member.relayUserId ?? member.userId,
                memberOnly: !isWorkspaceOwner(principal),
                expectedMembershipGeneration: member.membershipGeneration,
              },
            },
            principal,
          ),
        );

        if (result.status === 403)
          return { kind: "rejected", status: 403, body: result.body };

        if (result.status === 409) {
          const refreshed = await withTeamRelayTimeout(() =>
            callConnectTeamRelay(
              deps,
              plugins,
              {
                method: "GET",
                path: "/api/connect/team/members",
              },
              principal,
            ),
          );

          const snapshot = relayTeamSnapshotSchema.safeParse(refreshed.body);

          if (
            refreshed.status < 200 ||
            refreshed.status >= 300 ||
            !snapshot.success
          )
            return { kind: "uncertain" };

          const current = snapshot.data.members.find(
            (entry) => entry.userId === (member.relayUserId ?? member.userId),
          );

          if (
            current === undefined ||
            (current.membershipGeneration ?? current.joinedAt) >
              member.membershipGeneration
          ) {
            return { kind: "confirmed" };
          }

          if (
            existing.removalState === "active" &&
            (current.membershipGeneration ?? current.joinedAt) ===
              member.membershipGeneration
          ) {
            return { kind: "rejected", status: 409, body: result.body };
          }

          return { kind: "uncertain" };
        }

        const body = z
          .object({ membershipGeneration: z.number().int().nonnegative() })
          .safeParse(result.body);

        return {
          kind:
            result.status >= 200 &&
            result.status < 300 &&
            body.success &&
            body.data.membershipGeneration === member.membershipGeneration
              ? "confirmed"
              : "uncertain",
        };
      } catch {
        return { kind: "uncertain" };
      }
    })();

    if (relay.kind === "rejected") {
      throwForRelayFailure(
        relay.status,
        relay.body,
        "Could not remove team member",
      );
    }

    const current =
      getTeamMember(deps.db, member.userId) ??
      getTeamMemberRemoval(deps.db, member.userId);

    if (
      !current ||
      current.membershipGeneration !== member.membershipGeneration
    ) {
      throw new ApiError(
        409,
        "membership_changed",
        "Team membership changed while removal was in progress. Refresh the team.",
      );
    }

    markTeamMembershipMutation(deps);
    beginTeamMemberRemoval(deps.db, member.userId);
    const confirmed = relay.kind === "confirmed";
    const cleanup = revokeLocalMemberAccess(deps, plugins, member, confirmed);
    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    if ((await cleanup) && confirmed) {
      completeTeamMemberRemoval(
        deps.db,
        member.userId,
        member.membershipGeneration,
      );
    }

    const removal = getTeamMemberRemoval(deps.db, member.userId);

    if (
      !removal ||
      removal.membershipGeneration !== member.membershipGeneration
    ) {
      throw new ApiError(
        409,
        "membership_changed",
        "Team membership changed while removal was in progress. Refresh the team.",
      );
    }

    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    const response: TeamMemberRemovalResponse = {
      ok: true,
      removalState:
        removal.removalState === "removed" ? "removed" : "removal_pending",
      membershipGeneration: removal.membershipGeneration,
    };

    return context.json(response);
  });

  put(routes.updateWorkspace, async (context, payload) => {
    assertNotThreadCaller(context, "rename the workspace");
    requireOwnerRole(context, "rename the workspace");
    const saved = upsertWorkspaceName(deps.db, payload.name);
    deps.hub.notifySystem(["team-changed"], { kind: "all" });

    return context.json({ name: saved.name });
  });

  post(routes.createMobileCode, async (context) => {
    assertNotThreadCaller(context, "create a mobile pairing code");
    const principal = getRequestPrincipal(context);

    if (!isWorkspaceOwner(principal)) {
      const relayResult = await callConnectTeamRelay(
        deps,
        plugins,
        {
          method: "POST",
          path: "/api/connect/team/mobile-code",
          body: { userId: principal.relayUserId ?? principal.userId },
        },
        principal,
      );

      if (relayResult.status < 200 || relayResult.status >= 300) {
        throwForRelayFailure(
          relayResult.status,
          relayResult.body,
          "Could not generate a mobile pairing code",
        );
      }

      const parsed = relayMobileCodeResponseSchema.parse(relayResult.body);

      return context.json({
        code: parsed.code,
        serverUrl: parsed.serverUrl,
        expiresAt:
          parsed.expiresAt ?? Date.now() + (parsed.expiresInMs ?? 600_000),
      });
    }

    const result = await invokeConnectRpc(plugins, "createMachineCode", null, {
      userId: principal.userId,
      role: principal.role,
    });

    const parsed = relayMobileCodeResponseSchema.parse(result);

    return context.json({
      code: parsed.code,
      serverUrl: parsed.serverUrl,
      expiresAt:
        parsed.expiresAt ?? Date.now() + (parsed.expiresInMs ?? 600_000),
    });
  });
}
