import type {
  ExperimentalPluginRpcHandlerContext as Context,
  PluginApi,
  RuleWatch,
} from "@omnyo/plugin-sdk";
import type { createBotAccess } from "./bot-access.js";
import type { Db } from "./data.js";
import { listProfiles } from "./bot-profile-store.js";
import { verifiedBotOwner } from "./bot-profile.js";
import { createAccessStore } from "./bot-access-store.js";
import type { EvidenceScope, Selection } from "./bot-suggestion-contract.js";
import { reviewedChecks } from "./bot-suggestion-checks.js";
import { hash, changed } from "./bot-suggestion-store.js";
import type { Slice, SuggestionReader } from "./bot-suggestions.js";
import type { Signal } from "./bot-suggestion-sources.js";

export function privateAudienceEpoch(api: PluginApi, ownerId: string) {
  return (
    api.experimental_team?.listMembers().find((m) => m.userId === ownerId)
      ?.membershipGeneration ?? 0
  );
}

export function productionSuggestions(
  api: PluginApi,
  db: Db,
  access: ReturnType<typeof createBotAccess>,
): SuggestionReader & {
  checks(scope: EvidenceScope, grantId?: string): Signal[] | null;
} {
  const home = api.experimental_botSubmissions?.privateAsk;
  const grants = createAccessStore(db);
  const directory = api.experimental_botSources;

  function choices(projectId: string, ctx: Context) {
    const { ownerKey } = verifiedBotOwner(ctx);
    const project = home?.project(projectId);

    if (
      !project ||
      ctx.experimental_callerUser?.userId !== "local-owner" ||
      ctx.callerSurface !== "app"
    )
      return [];

    return listProfiles(db, ownerKey, new Set([projectId]), projectId).flatMap(
      (p) =>
        p.assignments.flatMap((a) =>
          p.state === "active" && a.state === "active"
            ? [
                {
                  target: {
                    projectId,
                    profileId: p.profileId,
                    assignmentId: a.assignmentId,
                    generation: a.generation,
                  },
                  project,
                  name: a.pinnedRole?.name ?? p.name,
                  roleRevision: a.roleRevision,
                  assignmentRevision: a.revision,
                },
              ]
            : [],
        ),
    );
  }

  function assignment(target: Selection, ctx: Context) {
    const session = verifiedBotOwner(ctx);

    const found = choices(target.projectId, ctx).find(
      (x) =>
        x.target.profileId === target.profileId &&
        x.target.assignmentId === target.assignmentId &&
        x.target.generation === target.generation,
    );

    if (!found) return null;
    const ownerId = ctx.experimental_callerUser!.userId;

    return {
      state: "active" as const,
      expiresAt: session.expiresAt,
      scope: {
        ...found.target,
        ownerId,
        workspaceId: session.ownerKey,
        audienceId: "private",
        audienceEpoch: privateAudienceEpoch(api, ownerId),
        assignmentRevision: found.assignmentRevision,
        roleRevision: found.roleRevision,
      },
    };
  }

  function permitted(s: EvidenceScope) {
    return access
      .watchGrants(s.ownerId)
      .filter(
        ({ grant: { scope: a } }) =>
          a.principalId === s.ownerId &&
          a.workspaceId === s.workspaceId &&
          a.profileId === s.profileId &&
          a.assignmentId === s.assignmentId &&
          a.assignmentRevision === s.assignmentRevision &&
          a.generation === s.generation &&
          a.projectId === s.projectId &&
          a.audience === s.audienceId,
      );
  }

  function watches(s: EvidenceScope) {
    const snapshot =
      api.experimental_investigations?.watches?.(s.ownerId) ?? changed();

    const allowed = permitted(s);

    return snapshot.filter((w) =>
      allowed.some(
        ({ target, grant: g }) =>
          target.repo === w.target.repo.toLowerCase() &&
          target.number === w.target.number &&
          g.grantId === w.grantId &&
          g.grantRevision === w.grantRevision &&
          g.connectionRevision === w.connectionRevision,
      ),
    );
  }

  function usage(s: EvidenceScope) {
    const latest = api.experimental_botRuns
      ?.list(s.projectId)
      .filter(
        (r) => r.assignmentId === s.assignmentId && r.projectId === s.projectId,
      )
      .sort((a, b) => (b.lastContact ?? 0) - (a.lastContact ?? 0))[0];

    if (!latest) return {};
    const { assignment, resetAt } = latest.usage;

    return {
      usage: String(assignment.used) + " starts",
      quota: String(assignment.limit) + " starts",
      resetAt,
      ...(latest.holdReason &&
        latest.state.phase !== "terminal" && { hold: latest.holdReason }),
    };
  }

  function github(scope: EvidenceScope, ctx: Context): Slice | null {
    const registration = directory?.inspect("workspace-github", "0.2.3");

    if (registration?.kind !== "active") return null;

    const slice: Slice = {
      scope,
      issuer: "GitHub",
      issuerRevision: registration.registrationId,
      expiresAt: verifiedBotOwner(ctx).expiresAt,
      current() {
        const current = directory?.inspect("workspace-github", "0.2.3");

        if (
          current?.kind !== "active" ||
          current.registrationId !== slice.issuerRevision
        )
          return null;
        const live = watches(scope);

        if (!live.length) return null;
        const signals: Signal[] = [];
        const meters = usage(scope);

        for (const watch of live) {
          const checks = reviewedChecks(watch);
          const until = deadline(watch);

          if (!checks || until <= Date.now()) {
            slice.incomplete = true;
            continue;
          }

          slice.expiresAt = Math.min(slice.expiresAt, until);

          for (const check of checks) signals.push({ ...check, ...meters });
        }

        return signals;
      },
    };

    return slice;
  }

  function deadline(w: RuleWatch) {
    return Math.min(
      (w.observedAt ?? 0) + 600000,
      grants.get(w.grantId).expiresAt ?? Number.MAX_SAFE_INTEGER,
    );
  }

  return {
    assignment,
    rankingEpoch: (scope) => scope.assignmentRevision,
    checks(scope, grantId) {
      const issuer = directory?.inspect("workspace-github", "0.2.3");

      if (
        issuer?.kind !== "active" ||
        !issuer.adapter ||
        !api.experimental_investigations?.watches
      )
        return null;

      const allowed = permitted(scope).filter(
        ({ grant: g }) =>
          g.duration === "project" && (!grantId || grantId === g.grantId),
      );

      if (!allowed.length) return null;
      const live = watches(scope);
      const signals: Signal[] = [];

      for (const { grant } of allowed) {
        const matches = live.filter((w) => w.grantId === grant.grantId);
        const w = matches[0];

        if (
          !w ||
          matches.length !== 1 ||
          deadline(w) <= Date.now() ||
          !access.githubWatch.current(grant)
        )
          return null;
        const checks = reviewedChecks(w);

        if (!checks) return null;
        signals.push(...checks);
      }

      return signals;
    },
    github,
    list: (project, ctx) =>
      choices(project, ctx).map(({ target, name, project }) => ({
        ...target,
        name,
        project,
      })),
    resolve(target, ctx) {
      const live = assignment(target, ctx);

      if (!live) return null;
      const { scope } = live;

      const active = permitted(scope);

      return {
        scope,
        issuerRevision: hash(
          scope,
          active.map(({ grant: g }) => [
            g.grantId,
            g.grantRevision,
            g.connectionRevision,
          ]),
        ),
        expiresAt: Math.min(
          live.expiresAt,
          ...active.map(
            ({ grant: g }) => grants.get(g.grantId).expiresAt ?? live.expiresAt,
          ),
        ),
        pulls: active.map(({ target: { repo, number } }) => ({ repo, number })),
      };
    },
    work: (scope, proof, ctx) =>
      directory?.suggestions?.work()?.verify(scope, proof, ctx) ?? null,
    accepted: (key) => directory?.suggestions?.work()?.accepted(key) === true,
    async read(source, scope, ctx) {
      if (source === "GitHub") return github(scope, ctx);

      const {
        workspaceId,
        ownerId,
        projectId,
        assignmentId,
        generation,
        audienceId,
      } = scope;

      return {
        scope,
        issuer: source,
        issuerRevision: hash(scope),
        expiresAt: verifiedBotOwner(ctx).expiresAt,
        current() {
          const key = JSON.stringify([
            workspaceId,
            ownerId,
            projectId,
            assignmentId,
            generation,
            audienceId,
          ]);

          const thread =
            db
              .prepare<[string], { thread_id: string | null }>(
                "SELECT thread_id FROM bot_homes WHERE scope=? AND closed=0",
              )
              .get(key)?.thread_id ?? null;

          if (source === "Bots" && !thread) return [];
          const questions = home?.questions?.(projectId, thread);

          if (!questions) return null;

          return questions
            .filter((q) => (q.threadId === thread) === (source === "Bots"))
            .map((q) => ({
              kind: "question" as const,
              open: true,
              threadId: q.threadId,
              questionId: q.id,
              decision: q.required,
              objectId: q.id,
              reference: hash(scope, q.threadId, q.id, q.revision),
              revision: String(q.revision),
              title: q.title,
              link:
                "/projects/" +
                encodeURIComponent(projectId) +
                "/threads/" +
                encodeURIComponent(q.threadId),
              changedAt: q.updatedAt,
              observedAt: Date.now(),
              ...(source === "Bots" && usage(scope)),
            }));
        },
      };
    },
  };
}
