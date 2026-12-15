import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  BotSourceDirectory,
  ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import { createAccessStore } from "./bot-access-store.js";
import { listAutomationsForProject, type Db } from "./data.js";
import { sourceKey } from "./luna-cards.js";
import { lunaPolicy, type LunaFact } from "./luna-contract.js";
import {
  lunaScopeKey,
  lunaBindings,
  type LunaPlatform,
  type LunaScope,
} from "./luna.js";
import type { LunaProjection } from "./luna-sources.js";

type Change = Parameters<LunaPlatform["review"]>[0];

type Project = NonNullable<
  ReturnType<NonNullable<BotSourceDirectory["luna"]>["inspect"]>
>;

const id = z.string().min(1);

const time = z.int().nonnegative();

const chats = z
  .array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("excerpt"),
        threadId: id,
        path: id,
        text: id,
        sequence: time,
        observedAt: time,
      }),
      z.object({
        kind: z.literal("metadata"),
        threadId: id,
        path: id,
        status: id,
        updatedAt: time,
        questions: z.array(z.object({ id, revision: time, updatedAt: time })),
        waits: z.array(z.object({ id, updatedAt: time, generation: time })),
        callbacks: z.array(z.object({ id, createdAt: time })),
      }),
    ]),
  )
  .max(50);

const room = z.object({
  channelId: id,
  projectId: id,
  revision: time,
  references: z
    .array(z.object({ messageId: id, threadId: id, observedAt: time }))
    .max(20),
});

const canvas = z.object({
  sectionId: id,
  projectId: id,
  revision: time,
  observedAt: time,
  links: z
    .array(z.object({ threadId: id, state: z.enum(["open", "resolved"]) }))
    .max(100),
});

const summary = { title: id, observedAt: time, changedAt: time };

const work = z.object({
  problems: z.array(id),
  facts: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        ...summary,
        kind: z.literal("stale"),
        taskId: id,
        taskKey: id,
        status: id,
      }),
      z.object({
        ...summary,
        kind: z.enum(["deployment", "unreviewed", "request"]),
        repo: id,
        number: time,
        head: id,
      }),
    ]),
  ),
});

function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function denied(): never {
  throw new Error("Review Luna’s selected sources and owner access.");
}

function projection(
  db: Db,
  scope: LunaScope,
  owner: Project,
): LunaProjection | null {
  const {
    assignment: { projectId, assignmentId, generation },
    source: { kind },
  } = scope;

  const data = owner.project();

  if (!data) return null;

  function resolve(threadId: string) {
    const link = owner.link(threadId);

    return link
      ? {
          obligation: { kind: "run" as const, issuer: "chat", runId: threadId },
          actor: "Chat",
          link: "Chat " + threadId,
        }
      : null;
  }

  switch (kind) {
    case "room":
      return { kind, ...room.parse(data), resolve };
    case "canvas":
      return { kind, ...canvas.parse(data), resolve };
    case "questions":
    case "excerpt":
      return { kind, chats: chats.parse(data) };
    case "jobs":
      return {
        kind,
        automations: listAutomationsForProject(db, projectId)
          .slice(0, 50)
          .map(({ id }) => ({
            id,
            reference: {
              actor: "Automation",
              link: "Job " + id,
              obligation: { kind: "run", issuer: "automations", runId: id },
            },
          })),
        otherRuns: [],
      };
    case "work":
    case "github": {
      const slice = work.parse(data);

      if (
        slice.problems.includes("links") ||
        (kind === "github" && slice.problems.length)
      )
        return null;
      const facts: LunaFact[] = [];

      for (const row of slice.facts) {
        const { title, observedAt } = row;

        if (row.kind === "stale") {
          if (kind === "work")
            facts.push({
              id: row.taskId,
              revision: hash([row.taskId, title, row.status, row.changedAt]),
              title,
              observedAt,
              actor: "Work",
              status: row.status,
              kind: "opportunity",
              path: "/plugins/tasks/tasks/" + encodeURIComponent(row.taskKey),
              obligation: {
                kind: "task",
                assignmentId,
                generation,
                workId: row.taskId,
              },
              link: row.taskKey,
            });
        } else if (kind === "github") {
          const ref = hash([
            row.kind,
            row.repo,
            row.number,
            row.head,
            row.changedAt,
          ]);

          facts.push({
            id: ref,
            revision: ref,
            title,
            observedAt,
            actor: "Work",
            status: row.kind,
            kind: row.kind === "request" ? "decision" : "opportunity",
            path: "/plugins/tasks/tasks",
            obligation: { kind: "run", issuer: "work", runId: ref },
            link: row.repo + "#" + String(row.number),
          });
        }
      }

      return { kind, facts };
    }
  }
}

export function productionLuna(
  db: Db,
  directory: Pick<
    BotSourceDirectory,
    "luna" | "activeGrantSession" | "inspect"
  >,
) {
  const host = directory.luna ?? denied();
  const access = createAccessStore(db);
  const workspaceId = host.workspace();

  function coverage(ownerId: string) {
    const row = db
      .prepare<
        [string, string],
        {
          policy: string;
          bindings: string;
          revision: number;
          profileId: string;
        }
      >(
        "SELECT profile_id AS profileId,policy,bindings,revision FROM luna_coverage WHERE workspace_id=? AND owner_id=?",
      )
      .get(workspaceId, ownerId);

    if (row)
      return {
        ...row,
        policy: lunaPolicy.parse(JSON.parse(row.policy)),
        assignments: lunaBindings.parse(JSON.parse(row.bindings)),
      };
  }

  function prepare(change: Change, ctx: Context) {
    const { ownerId, sessionId, policy } = change;

    if (
      change.workspaceId !== workspaceId ||
      workspaceId !== host.workspace() ||
      !directory.activeGrantSession(ownerId, sessionId)
    )
      return denied();
    const issuer = directory.inspect("automations", "0.1.0");

    if (issuer.kind !== "active") return denied();

    const projects = policy.projects.map(({ projectId, sources }) => ({
      projectId,
      sources: sources.map((source) => {
        const key = sourceKey(source);

        if (policy.state !== "active")
          return { key, kind: source.kind, connectionRevision: "paused" };

        const { connectionRevision } =
          host.inspect(projectId, source, ctx) ?? denied();

        return { key, kind: source.kind, connectionRevision };
      }),
    }));

    return { issuer, projects, proof: hash([issuer.artifact, projects]) };
  }

  function current(scope: LunaScope) {
    const live = coverage(scope.ownerId);

    if (
      !live ||
      live.policy.state !== "active" ||
      live.profileId !== scope.profileId ||
      scope.workspaceId !== workspaceId ||
      host.workspace() !== workspaceId
    )
      return false;
    const source = access.find(scope.grant.grantId);
    const issuer = directory.inspect("automations", "0.1.0");

    const assignment = live.assignments.find(
      (a) => a.projectId === scope.assignment.projectId,
    );

    return (
      !!source &&
      issuer.kind === "active" &&
      source.artifact === issuer.artifact &&
      source.version === issuer.version &&
      source.issuer === issuer.pluginId &&
      source.contract === "luna." + scope.source.kind &&
      source.principal === scope.ownerId &&
      source.state === "active" &&
      source.request.projectId === scope.assignment.projectId &&
      source.revision === scope.grant.grantRevision &&
      source.connectionRevision === scope.grant.connectionRevision &&
      source.request.scope.resourceId === hash(sourceKey(scope.source)) &&
      directory.activeGrantSession(scope.ownerId, source.sessionId) &&
      assignment?.assignmentId === scope.assignment.assignmentId &&
      assignment.assignmentRevision === scope.assignment.assignmentRevision &&
      assignment.generation === scope.assignment.generation &&
      assignment.audienceId === scope.assignment.audienceId &&
      assignment.audienceEpoch === scope.assignment.audienceEpoch &&
      assignment.grants.some(
        (g) =>
          g.grantId === scope.grant.grantId &&
          g.key === sourceKey(scope.source),
      )
    );
  }

  function inspect(scope: LunaScope, ctx: Context) {
    if (
      !current(scope) ||
      ctx.experimental_humanActionContext?.sessionId !== scope.sessionId
    )
      return null;
    const owner = host.inspect(scope.assignment.projectId, scope.source, ctx);

    if (!owner || owner.connectionRevision !== scope.grant.connectionRevision)
      return null;

    return owner;
  }

  const jobReaders = new Set<(scope: LunaScope, ctx: Context) => LunaFact[]>();

  function project(scope: LunaScope, owner: Project, ctx?: Context) {
    const value = projection(db, scope, owner);

    if (value?.kind === "jobs" && jobReaders.size) {
      if (!ctx) return null;
      const otherRuns: LunaFact[] = [];

      for (const read of jobReaders) {
        if (!inspect(scope, ctx)) return null;
        otherRuns.push(...read(scope, ctx));
      }

      if (!inspect(scope, ctx)) return null;
      otherRuns.sort(
        (a, b) => b.observedAt - a.observedAt || a.id.localeCompare(b.id),
      );

      return { ...value, otherRuns: otherRuns.slice(0, 50) };
    }

    return value;
  }

  function jobScope(ownerId: string, projectId: string) {
    const live = coverage(ownerId);

    if (
      !live ||
      live.policy.state !== "active" ||
      live.policy.level !== "advise"
    )
      return null;
    const source = { kind: "jobs" as const };

    const target = live.assignments.find(
      (item) => item.projectId === projectId,
    );

    if (!target) return null;
    const { grants, ...assignment } = target;
    const grant = grants.find((g) => g.key === sourceKey(source));
    const sessionId = grant && access.find(grant.grantId)?.sessionId;

    if (!sessionId || !grant) return null;

    const scope = {
      ownerId,
      workspaceId,
      sessionId,
      source,
      assignment,
      profileId: live.profileId,
      grant,
    };

    return current(scope) ? scope : null;
  }

  const subscribers = new Set<(ownerId: string) => void>();

  const platform: LunaPlatform = {
    workspaceId,
    onInvalidated(notify) {
      subscribers.add(notify);

      return () => subscribers.delete(notify);
    },
    async review(change, ctx) {
      return prepare(change, ctx).proof;
    },
    apply(change, proof, ctx) {
      if (!ctx) return denied();
      const { issuer, projects, proof: live } = prepare(change, ctx);

      if (live !== proof) return denied();
      const { ownerId, sessionId } = change;
      const profileId = change.profileId ?? "luna:" + randomUUID();
      const previous = coverage(ownerId);

      for (const a of previous?.assignments ?? []) {
        for (const g of a.grants) {
          const old = access.find(g.grantId);

          if (old?.state === "active")
            access.revoke(old, "Luna coverage changed", Date.now());
        }
      }

      const revision = change.revision + 1;

      const assignments = projects.map(({ projectId, sources }) => {
        const assignmentId = "luna:" + hash([profileId, projectId]);
        const audienceId = "luna:" + hash([workspaceId, ownerId, assignmentId]);

        const grants = sources.map(({ key, kind, connectionRevision }) => {
          if (change.policy.state !== "active")
            return {
              key,
              connectionRevision,
              grantId: "paused:" + hash(key),
              grantRevision: revision,
            };
          const operation = "luna." + kind;

          const draft = access.save(ownerId, {
            projectId,
            operationId: "luna:" + randomUUID(),
            revision,
            required: true,
            scope: {
              workspaceId,
              profileId,
              assignmentId,
              generation: revision,
              assignmentRevision: revision,
              audience: audienceId,
              hostId: "coordinator",
              operation,
              resourceId: hash(key),
              accountId: audienceId,
              organizationId: "automations",
              purpose: "Private Luna brief",
              unattended: false,
              rule: null,
            },
          });

          access.issue(
            ownerId,
            sessionId,
            {
              ...draft,
              reviewId: randomUUID(),
              duration: "project",
              expiresAt: null,
            },
            {
              issuer: "automations",
              version: issuer.version,
              artifact: issuer.artifact,
              contract: operation,
              connectionRevision,
              accountLabel: "Private Luna brief",
              resourceLabel: kind,
            },
            Date.now(),
          );
          const grant = access.latest(ownerId, draft) ?? denied();

          return {
            key,
            grantId: grant.id,
            grantRevision: grant.revision,
            connectionRevision,
          };
        });

        return {
          projectId,
          assignmentId,
          generation: revision,
          assignmentRevision: revision,
          audienceId,
          audienceEpoch: revision,
          grants,
        };
      });

      return { profileId, assignments };
    },
    current,
    async read(scope, ctx) {
      const owner = inspect(scope, ctx);

      if (!owner) return { state: "held", reason: "revoked" };

      return {
        state: "ready",
        scopeKey: lunaScopeKey(scope),
        expiresAt: Math.min(
          Date.now() + 30000,
          ctx.experimental_humanActionContext?.expiresAt ?? 0,
        ),
        project: () => (current(scope) ? project(scope, owner, ctx) : null),
      };
    },
  };

  return {
    platform,
    coverage,
    inspect,
    project,
    jobScope,
    registerJobs(read: (scope: LunaScope, ctx: Context) => LunaFact[]) {
      jobReaders.add(read);
    },
  };
}
