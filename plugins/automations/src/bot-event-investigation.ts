import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type {
  PluginApi,
  InvestigationRule,
  RuleWatch,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  createAccessStore,
  scopeFor,
  type StoredGrant,
} from "./bot-access-store.js";
import type { createBotAccess } from "./bot-access.js";
import { listProfiles } from "./bot-profile-store.js";
import type { BotSchedules } from "./bot-schedules.js";
import {
  waitChoices,
  policy,
  sourceRpc,
  type Policy,
  type Target,
  type EventSource,
  type Evidence,
} from "./bot-event-contract.js";
import {
  requireAdmin,
  type BotEventOwnerFactory,
  type BotEventOwners,
  type Attempt,
} from "./bot-events.js";

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

const grant = (g: StoredGrant) => ({ id: g.id, revision: g.revision });

export function eventRequest(
  a: Attempt | null | undefined,
): InvestigationRule | null {
  if (!a || a.policy.filter.kind !== "github") return null;
  const p = a.policy;

  return {
    id: p.triggerId,
    revision: a.revision,
    requestId: a.reference.requestId,
    ownerId: p.principal,
    watchId: a.policy.filter.watch.watchId,
    head: a.event.head,
    epoch: a.policy.filter.watch.epoch,
    check: a.event.revision,
    expires: a.expiresAt,
    edit: a.mode === "fix" ? (p.options?.edit ?? null) : null,
  };
}

const issue = z.object({
  id: z.string(),
  projectId: z.string(),
  organization: z.string(),
  level: z.string(),
  lastSeen: z.string(),
  status: z.string(),
  substatus: z.string(),
});

type Source = {
  source: EventSource;
  g: StoredGrant;
  watch?: RuleWatch;
  stream?: string;
  provider?: RuleWatch["streams"][number]["provider"];
};

export function productionEvents(
  db: Db,
  api: PluginApi,
  access: ReturnType<typeof createBotAccess>,
  schedules: BotSchedules,
): BotEventOwnerFactory {
  const core = api.experimental_investigations;
  const store = createAccessStore(db);

  function sources(
    target: Omit<Target, "triggerId">,
    principal: string,
    workspace?: string,
    offline?: () => void,
  ) {
    const { projectId, assignmentId, generation } = target;
    const found = new Map<string, Source>();

    const eligible = (g: StoredGrant) => {
      const s = g.request.scope;

      return (
        g.state === "active" &&
        g.duration === "project" &&
        g.expiresAt !== null &&
        g.expiresAt > Date.now() &&
        (!workspace || s.workspaceId === workspace) &&
        s.unattended &&
        !s.rule &&
        s.audience === "private" &&
        g.principal === principal &&
        g.request.projectId === projectId &&
        s.assignmentId === assignmentId &&
        s.generation === generation &&
        api.experimental_botSources?.activeGrantSession(principal, g.sessionId)
      );
    };

    for (const g of store.usage(principal, "sentry")) {
      if (!eligible(g) || g.request.scope.operation !== "sentry.issues.summary")
        continue;
      const s = g.request.scope;
      const triggerId = hash(["sentry", s.organizationId, s.resourceId]);
      found.set(triggerId, {
        g,
        source: {
          target: { projectId, assignmentId, generation, triggerId },
          name: g.resourceLabel,
          repo: "Sentry · " + s.organizationId,
          number: null,
        },
      });
    }

    if (
      "triggerId" in target &&
      typeof target.triggerId === "string" &&
      found.has(target.triggerId)
    )
      return found;

    if (
      store
        .usage(principal, "workspace-github")
        .some(
          (g) =>
            eligible(g) && g.request.scope.operation === "github.checks.read",
        )
    ) {
      let watches;

      try {
        if (!core?.watches) throw new Error("GitHub watches unavailable.");
        watches = core.watches(principal);
      } catch (error) {
        if (!offline) throw error;
        offline();

        return found;
      }

      for (const w of watches) {
        if (
          w.scope.assignmentId !== assignmentId ||
          w.scope.projectId !== projectId ||
          w.scope.generation !== generation
        )
          continue;
        const g = store.get(w.grantId);

        if (
          !eligible(g) ||
          g.revision !== w.grantRevision ||
          !isDeepStrictEqual(scopeFor(principal, g.request), w.scope)
        )
          continue;

        for (const { key, name, provider } of w.streams) {
          const stream = hash(key);
          const triggerId = hash([w.watchId, stream]);
          found.set(triggerId, {
            g,
            watch: w,
            stream,
            provider,
            source: {
              target: { projectId, assignmentId, generation, triggerId },
              name,
              repo: w.target.repo,
              number: w.target.number,
            },
          });
        }
      }
    }

    return found;
  }

  api.rpc.register(
    sourceRpc,
    {
      async bot_event_waits(input, ctx) {
        const { principal, workspaceId } = requireAdmin(ctx, Date.now());

        if (!sources(input, principal, workspaceId).has(input.triggerId))
          throw new Error("Review this source first.");

        const choices = await api.sdk.plugins.callRpc({
          pluginId: "state-machines",
          method: "sm_bot_choices",
          input: { principal, projectId: input.projectId },
          outputSchema: waitChoices,
          signal: ctx.experimental_signal,
        });

        if (
          !isDeepStrictEqual(requireAdmin(ctx, Date.now()), {
            principal,
            workspaceId,
          }) ||
          !sources(input, principal, workspaceId).has(input.triggerId)
        )
          throw new Error("Access changed.");

        return choices;
      },
      bot_event_sources(input, ctx) {
        const { principal, workspaceId } = requireAdmin(ctx, Date.now());
        let githubUnavailable = false;

        const found = sources(input, principal, workspaceId, () => {
          githubUnavailable = true;
        });

        const available = [...found.values()].map((item) => item.source);

        const saved = db
          .prepare<
            [string, string, string, string, number],
            { triggerId: string }
          >(`
     SELECT json_extract(policy,'$.triggerId') AS triggerId FROM bot_event_rules
     WHERE revision=(SELECT max(history.revision) FROM bot_event_rules history WHERE history.key=bot_event_rules.key)
       AND json_extract(policy,'$.principal')=? AND json_extract(policy,'$.workspaceId')=?
       AND json_extract(policy,'$.projectId')=? AND json_extract(policy,'$.assignmentId')=? AND json_extract(policy,'$.generation')=?
   `)
          .all(
            principal,
            workspaceId,
            input.projectId,
            input.assignmentId,
            input.generation,
          );

        for (const { triggerId } of saved)
          if (!found.has(triggerId))
            available.push({
              target: { ...input, triggerId },
              name: triggerId.slice(0, 12),
              repo: "Saved rule · Check access",
              number: null,
            });

        return { sources: available, githubUnavailable };
      },
    },
    { experimental_discoverable: false },
  );

  const review: BotEventOwners["review"] = (
    target,
    principal,
    level,
    revision,
    options,
  ) => {
    const item = sources(target, principal).get(target.triggerId);

    if (!item)
      return {
        policy: null,
        reason:
          "Review the watch and grant background access for this assignment.",
      };
    const { g, watch: w, provider, stream } = item;
    const s = scopeFor(principal, g.request);

    const a = listProfiles(
      db,
      s.workspaceId,
      new Set([s.projectId]),
      s.projectId,
    )
      .find((p) => p.profileId === s.profileId && p.state === "active")
      ?.assignments.find(
        (a) =>
          a.assignmentId === s.assignmentId &&
          a.state === "active" &&
          a.generation === s.generation &&
          a.revision === s.assignmentRevision,
      );

    if (!a)
      return {
        policy: null,
        reason: "Enable this assignment and review its access.",
      };

    if (!w) access.prepare(g.id, g.revision, s, "event-review");
    const fix = level === "fix";

    const worker =
      w && (level === "investigate" || fix)
        ? core?.eventAccess?.(w, fix, provider !== "status")
        : null;

    const grants = worker?.access.grants ?? [];
    const model = grants[0];
    const diff = grants.find((x) => x.operation === "github.diff.read");
    const gate = options?.gate;
    let condition: Policy["condition"] = null;
    let pin: string | undefined;

    if (gate?.family === "command") {
      const review = schedules.conditionReview(gate.target);
      const b = review.access;

      if (
        !review.check ||
        !b.inputGrant ||
        b.ownerId !== principal ||
        b.workspaceId !== s.workspaceId ||
        b.target.assignmentId !== s.assignmentId ||
        b.target.generation !== s.generation ||
        b.target.projectId !== s.projectId ||
        b.hostId !== s.hostId
      )
        throw new Error("Review the check in this assignment.");
      pin = review.revision;
      condition = {
        family: "command",
        target: gate.target,
        hostId: b.hostId,
        grant: b.inputGrant,
        revision: b.ruleRevision,
        scriptDigest: review.check.scriptDigest,
      };
    } else if (gate) {
      if (
        (gate.family === "host" && gate.target !== s.hostId) ||
        (gate.family === "file" && !gate.target.startsWith(s.hostId + ":"))
      )
        throw new Error("Select the reviewed host.");
      condition = {
        family: gate.family,
        target: gate.target,
        revision,
        grant: { id: target.triggerId, revision },
      };
    }

    const p = policy.parse({
      ...target,
      principal,
      workspaceId: s.workspaceId,
      assignmentRevision: s.assignmentRevision,
      roleRevision: a.roleRevision,
      audience: s.audience,
      level,
      ...(options && { options }),
      authority: hash([grants, pin]),
      accountRevision: g.connectionRevision,
      connection: w ? s.accountId.split(":")[0] : s.accountId,
      sourceGrant: grant(g),
      actionId: s.assignmentId,
      actionRevision: revision,
      expiresAt: Math.min(
        g.expiresAt!,
        ...grants.map((ref) => store.get(ref.grantId).expiresAt ?? 0),
      ),
      maxAgeMs: 86400000,
      privateThreadId: "Private assignment activity",
      condition,
      wait: options?.wait ?? null,
      filter: w
        ? {
            kind: "github",
            repositoryId: w.target.repositoryId,
            repo: w.target.repo,
            prNumber: w.target.number,
            head: w.head,
            name: item.source.name,
            provider,
            stream,
            watch: {
              watchId: w.watchId,
              epoch: w.epoch,
              node: w.node,
              profileId: s.profileId,
              accountId: s.accountId,
              organizationId: s.organizationId,
              hostId: s.hostId,
              ruleRevision: null,
            },
          }
        : {
            kind: "sentry",
            projectId: s.resourceId,
            organization: s.organizationId,
          },
      allowance:
        worker && model
          ? {
              grant: { id: model.grantId, revision: model.revision },
              account: hash([model.accountId, model.connectionRevision]),
              hostId: s.hostId,
              hostIdentity: worker.hostIdentity,
              provider: "codex",
              model: worker.access.model,
              projectDaily: worker.assignment,
              workspaceDaily: worker.workspace,
            }
          : null,
      edit:
        w && fix && diff && options?.edit
          ? {
              grant: { id: diff.grantId, revision: diff.revision },
              repositoryId: w.target.repositoryId,
              change: "Repair this failed check",
              paths: [options.edit.file],
              tests: [options.edit.test],
              maxFiles: 1,
            }
          : null,
    });

    return {
      policy: p,
      reason:
        w && !w.ready ? "Refresh the pull request and review its head." : null,
    };
  };

  function inspect(p: Policy) {
    const source = sources(p, p.principal, p.workspaceId).get(p.triggerId);
    const w = source?.watch;
    const f = p.filter;
    const events: Extract<Evidence, { kind: "github" }>[] = [];

    if (w && w.ready && f.kind === "github") {
      for (const c of w.checks) {
        const occurrence = w.occurrences.find(
          (o) => o.revision === c.revision && hash(o.key) === f.stream,
        );

        if (!occurrence) continue;
        events.push({
          kind: "github",
          repo: w.target.repo,
          repositoryId: w.target.repositoryId,
          prNumber: w.target.number,
          head: w.head,
          name: c.name,
          provider: c.provider,
          runId: c.runId,
          attempt: c.attempt,
          checkId: c.id,
          revision: c.revision,
          conclusion: c.conclusion,
          occurredAt: occurrence.completedAt,
          ready: true,
          connection: p.connection,
          accountRevision: w.connectionRevision,
        });
      }
    }

    return {
      w,
      events: events.sort(
        (a, b) => a.occurredAt - b.occurredAt || a.checkId - b.checkId,
      ),
    };
  }

  const verify: BotEventOwners["verify"] = (p, revision, event) => {
    try {
      const target = {
        projectId: p.projectId,
        assignmentId: p.assignmentId,
        generation: p.generation,
        triggerId: p.triggerId,
      };

      const live = review(target, p.principal, p.level, revision, p.options);

      if (!live.policy) return "revoked";

      if (!isDeepStrictEqual(live.policy, p)) return "changed";

      if (live.reason) return "unavailable";

      if (
        event?.kind === "github" &&
        !inspect(p).events.some((e) => isDeepStrictEqual(e, event))
      )
        return "changed";

      return "current";
    } catch {
      return "unavailable";
    }
  };

  return () => ({
    review,
    verify,
    readable: (p) => verify(p, p.actionRevision) === "current",
    async observe(p, _cursor, wake) {
      if (p.filter.kind === "github") {
        const { w, events } = inspect(p);

        if (!w?.ready) return { kind: "incomplete" };

        return { kind: "complete", events };
      }

      if (!wake) return { kind: "incomplete" };
      const g = store.get(p.sourceGrant.id);
      const key = hash([p.triggerId, p.actionRevision, wake, g.id]);

      const cancelled = db
        .prepare<[string, string], { count: number }>(
          "SELECT count(*) AS count FROM bot_grant_calls WHERE principal=? AND operation_key GLOB ? AND state='cancelled'",
        )
        .get(p.principal, key + ":*")!.count;

      const call = access.prepare(
        g.id,
        g.revision,
        scopeFor(p.principal, g.request),
        key + ":" + cancelled,
      );

      const read = await access.read(call);

      if (read.state !== "completed" || !read.receiptId)
        return { kind: "unavailable" };

      const issues = await api.sdk.plugins.callRpc({
        pluginId: "sentry",
        method: "bot_issue_receipt",
        input: {
          receiptId: read.receiptId,
          operationKey: call.operationKey,
          revision: g.connectionRevision,
        },
        outputSchema: z.array(issue),
        signal: AbortSignal.timeout(10000),
      });

      return {
        kind: "issues",
        issues,
        accountRevision: g.connectionRevision,
        connection: p.connection,
      };
    },
    async start(a, current) {
      if (!current() || !core?.runEvent)
        return {
          kind: "held",
          reason: "Review the private investigation and its grants.",
        };

      return core.runEvent(a.reference.requestId, false);
    },
    async lookup(a) {
      return (
        core?.runEvent?.(a.reference.requestId, true) ?? { kind: "unknown" }
      );
    },
  });
}
