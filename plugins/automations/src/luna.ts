import { sourceKey } from "./luna-cards.js";
import { createHmac, randomBytes } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  ExperimentalPluginRpcHandlersWithContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { projectLunaFacts, type LunaProjection } from "./luna-sources.js";
import type { Db } from "./data.js";
import {
  lunaContract,
  lunaPolicy,
  lunaRole,
  lunaFact,
  type LunaEvidence,
  type LunaFact,
  type LunaPolicy,
  type LunaProblem,
  type LunaSettings,
  type LunaSource,
} from "./luna-contract.js";

export const lunaMigration = `CREATE TABLE luna_coverage (
  workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL, policy TEXT NOT NULL, bindings TEXT NOT NULL,
  PRIMARY KEY(workspace_id,owner_id), UNIQUE(workspace_id,profile_id)
)`;

const ref = z.string().min(1);

export const lunaBindings = z.array(
  z.strictObject({
    projectId: ref,
    assignmentId: ref,
    generation: z.number().int().positive(),
    assignmentRevision: z.number().int().positive(),
    audienceId: ref,
    audienceEpoch: z.number().int().nonnegative(),
    grants: z.array(
      z.strictObject({
        key: ref,
        grantId: ref,
        grantRevision: z.number().int().positive(),
        connectionRevision: ref,
      }),
    ),
  }),
);

type Assignment = z.infer<typeof lunaBindings>[number];

type Owner = { workspaceId: string; ownerId: string; sessionId: string };

export type LunaScope = Owner & {
  profileId: string;
  assignment: Omit<Assignment, "grants">;
  source: LunaSource;
  grant: Assignment["grants"][number];
};

type Change = Owner & {
  profileId: string | null;
  role: typeof lunaRole;
  policy: LunaPolicy;
  revision: number;
};

export function lunaScopeKey(scope: LunaScope) {
  const {
    workspaceId,
    ownerId,
    sessionId,
    profileId,
    assignment,
    source,
    grant,
  } = scope;

  return JSON.stringify([
    workspaceId,
    ownerId,
    sessionId,
    profileId,
    lunaRole.revision,
    assignment.projectId,
    assignment.assignmentId,
    assignment.generation,
    assignment.assignmentRevision,
    assignment.audienceId,
    assignment.audienceEpoch,
    sourceKey(source),
    grant.grantId,
    grant.grantRevision,
    grant.connectionRevision,
  ]);
}

export type LunaSlice =
  | { state: "held"; reason: LunaProblem["reason"] }
  | {
      state: "ready";
      scopeKey: string;
      expiresAt: number;
      project: () => LunaProjection | null;
    };

export interface LunaPlatform {
  workspaceId: string;
  review(change: Change, ctx: Context): Promise<string>;
  /** Revalidate the reviewed grants and apply the reserved assignments in the coverage transaction. */
  apply(
    change: Change,
    approvalRevision: string,
    ctx?: Context,
  ): { profileId: string; assignments: Assignment[] };
  onInvalidated(notify: (ownerId: string) => void): () => void;
  changed?(ownerId: string): Promise<void>;
  current(scope: LunaScope): boolean;
  /** Resolve an opaque routing reference from approved fields. Opening it rechecks the full scope. */
  routingReference?(scope: LunaScope, fact: LunaFact): string | null;
  read(scope: LunaScope, context: Context): Promise<LunaSlice>;
}

function requireOwner(ctx: Context, workspaceId: string, admin = false) {
  const human:
    | (NonNullable<Context["experimental_humanActionContext"]> & {
        ownerKey?: string;
      })
    | null
    | undefined = ctx.experimental_humanActionContext;

  const user = ctx.experimental_callerUser;

  if (
    ctx.experimental_signal.aborted ||
    ctx.experimental_caller.kind !== "client" ||
    ctx.callerSurface !== "app" ||
    user?.role !== "owner" ||
    !user.userId ||
    !workspaceId ||
    !human?.ownerInteractive ||
    human.ownerKey !== workspaceId ||
    !human.sessionId ||
    !(human.expiresAt > Date.now()) ||
    (admin && !human.ownerAdminInteractive)
  )
    throw new Error("Verify your owner session in Bot access.");

  return {
    workspaceId,
    ownerId: user.userId,
    sessionId: human.sessionId,
    canEdit: human.ownerAdminInteractive,
    expiresAt: human.expiresAt,
  };
}

function checkBindings(policy: LunaPolicy, assignments: Assignment[]) {
  if (
    assignments.length !== policy.projects.length ||
    policy.projects.some((project) => {
      const match = assignments.find(
        (item) => item.projectId === project.projectId,
      );

      return (
        !match ||
        match.grants.length !== project.sources.length ||
        project.sources.some(
          (source) =>
            !match.grants.some((grant) => grant.key === sourceKey(source)),
        )
      );
    })
  )
    throw new Error("Luna’s project access changed. Review sources again.");
}

export function createLunaHandlers(
  db: Db,
  platform: LunaPlatform,
  invalidate: (ownerId: string) => void,
): ExperimentalPluginRpcHandlersWithContext<typeof lunaContract> {
  const key = randomBytes(32);

  const read = db.prepare<
    [string, string],
    { revision: number; policy: string; bindings: string; profileId: string }
  >(
    "SELECT revision, policy, bindings, profile_id AS profileId FROM luna_coverage WHERE workspace_id=? AND owner_id=?",
  );

  function load(owner: Owner & { canEdit: boolean }) {
    const row = read.get(owner.workspaceId, owner.ownerId);

    const settings: LunaSettings = {
      revision: row?.revision ?? 0,
      canEdit: owner.canEdit,
      policy: row
        ? lunaPolicy.parse(JSON.parse(row.policy))
        : { level: "advise", state: "disabled", projects: [] },
    };

    const assignments = row ? lunaBindings.parse(JSON.parse(row.bindings)) : [];
    checkBindings(settings.policy, assignments);

    return { settings, assignments, profileId: row?.profileId ?? null };
  }

  function checkChange(ctx: Context, change: Change) {
    const live = requireOwner(ctx, platform.workspaceId, true);

    if (
      live.workspaceId !== change.workspaceId ||
      live.ownerId !== change.ownerId ||
      live.sessionId !== change.sessionId ||
      load(live).settings.revision !== change.revision
    )
      throw new Error("Coverage changed. Refresh before editing.");
  }

  async function review(
    ctx: Context,
    input: { revision: number; policy: LunaPolicy },
    deadline?: number,
  ) {
    const owner = requireOwner(ctx, platform.workspaceId, true);
    const { settings, profileId } = load(owner);

    if (settings.revision !== input.revision)
      throw new Error("Coverage changed. Refresh before editing.");

    const change: Change = {
      workspaceId: owner.workspaceId,
      ownerId: owner.ownerId,
      sessionId: owner.sessionId,
      profileId,
      role: lunaRole,
      policy: input.policy,
      revision: input.revision,
    };

    const approvalRevision = await platform.review(change, ctx);
    checkChange(ctx, change);

    if (!approvalRevision)
      throw new Error("Source access could not be verified.");

    const expiresAt =
      deadline ?? Math.min(Date.now() + 300_000, owner.expiresAt);

    const digest = createHmac("sha256", key)
      .update(JSON.stringify([change, approvalRevision, expiresAt]))
      .digest("hex");

    return { change, approvalRevision, receipt: { digest, expiresAt } };
  }

  return {
    async luna_review(input, ctx) {
      return (await review(ctx, input)).receipt;
    },
    async luna_confirm(input, ctx) {
      const { change, approvalRevision, receipt } = await review(
        ctx,
        input,
        input.review.expiresAt,
      );

      const result = db
        .transaction(() => {
          checkChange(ctx, change);

          if (
            input.review.digest !== receipt.digest ||
            receipt.expiresAt <= Date.now()
          )
            throw new Error("Review the current sources again.");
          const next = platform.apply(change, approvalRevision, ctx);
          const owner = requireOwner(ctx, platform.workspaceId, true);

          if (
            owner.sessionId !== change.sessionId ||
            owner.workspaceId !== change.workspaceId ||
            owner.ownerId !== change.ownerId ||
            !next.profileId ||
            (change.profileId && next.profileId !== change.profileId)
          )
            throw new Error("The owner or profile changed.");
          checkBindings(change.policy, lunaBindings.parse(next.assignments));
          db.prepare(`INSERT INTO luna_coverage(workspace_id,owner_id,profile_id,revision,policy,bindings)
          VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,owner_id) DO UPDATE SET
          revision=excluded.revision, policy=excluded.policy, bindings=excluded.bindings
          WHERE luna_coverage.revision=excluded.revision-1`).run(
            owner.workspaceId,
            owner.ownerId,
            next.profileId,
            input.revision + 1,
            JSON.stringify(input.policy),
            JSON.stringify(next.assignments),
          );
          const saved = load(owner).settings;

          if (saved.revision !== input.revision + 1)
            throw new Error("Coverage changed.");

          return { ownerId: owner.ownerId, saved };
        })
        .immediate();

      invalidate(result.ownerId);
      await platform.changed?.(result.ownerId);

      return result.saved;
    },
    async luna_open({ projectId }, ctx) {
      const owner = requireOwner(ctx, platform.workspaceId);
      const { settings, assignments, profileId } = load(owner);
      const scopes: LunaScope[] = [];

      if (settings.policy.state === "active" && profileId) {
        for (const { grants, ...assignment } of assignments) {
          if (projectId !== null && assignment.projectId !== projectId)
            continue;

          const project = settings.policy.projects.find(
            (item) => item.projectId === assignment.projectId,
          )!;

          for (const source of project.sources) {
            const grant = grants.find(
              (item) => item.key === sourceKey(source),
            )!;

            scopes.push({
              workspaceId: owner.workspaceId,
              ownerId: owner.ownerId,
              sessionId: owner.sessionId,
              assignment,
              profileId,
              source,
              grant,
            });
          }
        }
      }

      const reads = await Promise.allSettled(
        scopes.map(async (scope) => {
          if (!platform.current(scope))
            return { state: "held", reason: "revoked" } as const;

          return platform.read(scope, ctx);
        }),
      );

      const live = requireOwner(ctx, platform.workspaceId);

      if (
        owner.sessionId !== live.sessionId ||
        owner.workspaceId !== live.workspaceId ||
        owner.ownerId !== live.ownerId ||
        load(live).settings.revision !== settings.revision
      )
        throw new Error("Coverage changed. Refresh the brief.");
      const problems: LunaProblem[] = [];

      const projected: {
        scope: LunaScope;
        items: LunaEvidence[];
        expiresAt: number;
      }[] = [];

      const evidence: LunaEvidence[] = [];
      let expiresAt = live.expiresAt;

      for (const [index, result] of reads.entries()) {
        const scope = scopes[index]!;

        const label = {
          projectId: scope.assignment.projectId,
          source: scope.source,
        };

        try {
          if (result.status === "rejected") {
            problems.push({ ...label, reason: "unavailable" });
            continue;
          }

          const slice = result.value;

          if (slice.state === "held") {
            problems.push({ ...label, reason: slice.reason });
            continue;
          }

          const projection =
            slice.scopeKey === lunaScopeKey(scope) &&
            slice.expiresAt > Date.now() &&
            platform.current(scope)
              ? slice.project()
              : null;

          const facts = projection && projectLunaFacts(db, scope, projection);

          if (!facts) {
            problems.push({ ...label, reason: "stale" });
            continue;
          }

          const items = z.array(lunaFact).max(100).parse(facts);
          projected.push({
            scope,
            items: items.map((item) => {
              if (
                settings.policy.level !== "advise" ||
                !platform.routingReference
              )
                return { ...item, ...label };

              const reader = requireOwner(ctx, platform.workspaceId);

              if (
                reader.sessionId !== owner.sessionId ||
                reader.workspaceId !== owner.workspaceId ||
                reader.ownerId !== owner.ownerId ||
                reader.expiresAt <= Date.now() ||
                slice.expiresAt <= Date.now() ||
                !platform.current(scope)
              )
                return { ...item, ...label };
              const routingReference = platform.routingReference(scope, item);

              return routingReference
                ? { ...item, ...label, routingReference }
                : { ...item, ...label };
            }),
            expiresAt: slice.expiresAt,
          });
        } catch {
          problems.push({ ...label, reason: "unavailable" });
        }
      }

      // SAFETY: One source projection can invalidate a previously checked grant.
      for (const { scope, items, expiresAt: until } of projected) {
        const label = {
          projectId: scope.assignment.projectId,
          source: scope.source,
        };

        try {
          if (!platform.current(scope)) {
            problems.push({ ...label, reason: "revoked" });
            continue;
          }

          if (until <= Date.now()) {
            problems.push({ ...label, reason: "stale" });
            continue;
          }

          evidence.push(...items);
          expiresAt = Math.min(expiresAt, until);
        } catch {
          problems.push({ ...label, reason: "unavailable" });
        }
      }

      const recipient = requireOwner(ctx, platform.workspaceId);
      expiresAt = Math.min(expiresAt, recipient.expiresAt);

      if (
        expiresAt <= Date.now() ||
        recipient.sessionId !== owner.sessionId ||
        recipient.workspaceId !== owner.workspaceId ||
        recipient.ownerId !== owner.ownerId ||
        load(recipient).settings.revision !== settings.revision
      )
        throw new Error("Refresh the brief to check access.");

      return {
        settings: { ...settings, canEdit: recipient.canEdit },
        expiresAt,
        evidence,
        problems,
      };
    },
  };
}

export function registerLuna(api: PluginApi, db: Db, platform: LunaPlatform) {
  function invalidate(ownerId: string) {
    api.realtime.publish("luna-changed", null, { userIds: [ownerId] });
  }

  api.onDispose(platform.onInvalidated(invalidate));
  api.rpc.register(lunaContract, createLunaHandlers(db, platform, invalidate), {
    experimental_discoverable: false,
  });
}
