import type { PluginApi } from "@omnyo/plugin-sdk";
import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import {
  createAutomation,
  getAutomation,
  getRunningAutomationRun,
  type Db,
} from "./data.js";
import {
  approvedModel,
  backgroundAssignment,
  type Background,
} from "./bot-upkeep-access.js";
import { nextBotTimes } from "./schedule-helpers.js";
import {
  type MaintenanceResolver,
  type MaintenanceOwners,
  type Review,
  type Scope,
  type Action,
  type Manifest,
  scopeId,
  reviewed,
  status,
  registerBotMaintenance,
  weeklySchedule,
} from "./bot-maintenance.js";
import { selectPage, type Changes } from "./bot-maintenance-proposals.js";
import {
  privateAudienceEpoch,
  productionSuggestions,
} from "./bot-suggestion-platform.js";
import { sourceCandidate } from "./bot-suggestion-sources.js";
import {
  target,
  type EvidenceScope,
  type Selection,
} from "./bot-suggestion-contract.js";
import { compare, scopeKey } from "./bot-suggestions.js";
import { hash } from "./bot-suggestion-store.js";
import { verifiedBotOwner } from "./bot-profile.js";
import type { createBotAccess } from "./bot-access.js";

export type Access = ReturnType<typeof createBotAccess>;

type Core = ReturnType<Background>;

type Reservation = Awaited<ReturnType<NonNullable<Core["upkeep"]>>>;

const key = z.strictObject({ target, action: reviewed.shape.action });

const choice = key.extend(
  reviewed.pick({ weekday: true, time: true, timezone: true }).shape,
);

const preview = z.strictObject({
  review: reviewed,
  accountName: z.string(),
  next: z.tuple([z.int(), z.int(), z.int()]),
});

export const upkeepContract = defineRpcContract({
  botUpkeep: {
    input: z.discriminatedUnion("command", [
      key.extend({ command: z.literal("status") }),
      key.extend({ command: z.literal("disable"), revision: z.string() }),
      choice.extend({ command: z.literal("preview") }),
      choice.extend({ command: z.literal("enable"), revision: z.string() }),
    ]),
    output: z.strictObject({
      active: preview.nullable(),
      proposed: preview.nullable(),
      status,
    }),
  },
});

type Binding = {
  evidence: EvidenceScope;
  scope: Scope;
  approval: string;
  name: string;
  policy: number;
};

function changed(): never {
  throw new Error(
    "Review the current private assignment, background cap and included Codex account. Cleanup also needs reflection in Knowledge.",
  );
}

function listRanking(
  api: PluginApi,
  db: Db,
  access: Access,
  scope: EvidenceScope,
): Changes {
  const verified =
    productionSuggestions(api, db, access).checks(scope) ?? changed();

  const candidates = verified
    .flatMap((signal) => {
      const item = sourceCandidate("GitHub", signal, false, new Set());

      return item ? [item] : [];
    })
    .sort(compare);

  const seen = new Set<string>();

  const suggestions = candidates
    .flatMap((item) => {
      if (seen.has(item.obligation)) return [];
      seen.add(item.obligation);

      const id = hash(
        scopeKey(scope),
        item.issuer,
        item.objectId,
        item.card.action,
      );

      const version = db
        .prepare<[string, string, number, number], { revision: number }>(
          `SELECT revision FROM bot_suggestions s WHERE key=? AND digest=? AND expires>?
      AND NOT EXISTS (SELECT 1 FROM bot_suggestion_dismissals d WHERE d.key=s.key AND d.digest=s.digest AND d.until>?)`,
        )
        .get(id, hash(id, item.material), Date.now(), Date.now());

      if (
        !version ||
        api.experimental_botSources?.suggestions
          ?.work()
          ?.accepted(hash(id, version.revision))
      )
        return [];

      return [
        {
          id,
          version: version.revision,
          summary: item.card.title,
          sources: [
            {
              issuer: item.issuer,
              object: item.objectId,
              revision: item.revision,
            },
          ],
        },
      ];
    })
    .slice(0, 5);

  return { action: "ranking", suggestions };
}

function scopeOf(e: EvidenceScope): Scope {
  return {
    workspaceId: e.workspaceId,
    projectId: e.projectId,
    assignmentId: e.assignmentId,
    generation: e.generation,
    botId: e.profileId,
    audience: e.audienceId,
    membershipEpoch: e.audienceEpoch,
    permissionEpoch: e.assignmentRevision,
  };
}

function show(review: Review, accountName: string) {
  const [a, b, c] = nextBotTimes(weeklySchedule(review), Date.now());
  const next: [number, number, number] = [a!, b!, c!];

  return { review, accountName, next };
}

function idFor(e: EvidenceScope, action: Action) {
  return "auto_" + hash(scopeId(scopeOf(e)), action).slice(0, 24);
}

export function privateScope(
  api: PluginApi,
  db: Db,
  target: Selection,
  ownerId: string,
  workspaceId: string,
): EvidenceScope {
  const { assignment, profile } = backgroundAssignment(db, target, workspaceId);

  if (
    profile.profileId !== target.profileId ||
    api.experimental_botSources?.checkScope({
      projectId: target.projectId,
      principalId: ownerId,
      operation: "bot_access_list",
      hostId: "coordinator",
    }) !== "allowed"
  )
    return changed();

  return {
    projectId: target.projectId,
    profileId: target.profileId,
    assignmentId: target.assignmentId,
    generation: target.generation,
    workspaceId,
    ownerId,
    assignmentRevision: assignment.revision,
    roleRevision: assignment.roleRevision,
    audienceId: "private",
    audienceEpoch: privateAudienceEpoch(api, ownerId),
  };
}

export async function reservePrivateText(
  prepare: NonNullable<Core["upkeep"]>,
  e: EvidenceScope,
  turn: ReturnType<typeof approvedModel>,
  id: string,
  revision: number,
  action: Action | "luna" | "exploration",
  attemptId: string,
  zone: string,
  contextDigest: string,
  operationDigest: string,
  current: () => boolean,
) {
  const { accountId, allowanceId, model, launcherRevision, cap } = turn.model;

  const operationKey = "upkeep/" + attemptId;

  const { accountRevision, allowanceId: live } = await turn.core.reviewModel(
    turn.hostId,
    accountId,
    model,
  );

  if (!current() || live !== allowanceId) return changed();

  return prepare({
    ownerId: e.ownerId,
    sessionId: turn.grant.sessionId,
    attemptId,
    zone,
    cap,
    current,
    intent: {
      storeId: turn.route.storeId,
      operationKey,
      workspaceId: e.workspaceId,
      botId: e.profileId,
      projectId: e.projectId,
      assignmentId: e.assignmentId,
      generation: e.generation,
      assignmentRevision: e.assignmentRevision,
      roleRevision: e.roleRevision,
      policyRevision: 3,
      executionRevision: e.assignmentRevision,
      audience: "private",
      destination: action,
      contextDigest,
      operationDigest,
      purpose: "upkeep",
      kind: "text",
      mode: "unattended",
      rule: { id, revision },
      parentId: null,
      rootId: null,
      attemptId,
      grants: turn.grants,
      route: {
        hostId: turn.hostId,
        hostIdentity: turn.route.hostIdentity,
        environment: "text",
        providerId: "codex",
        launcherRevision,
        profileId: null,
        accountId,
        accountRevision,
        allowanceId,
        routeId: operationKey,
        model,
        reasoningLevel: turn.reasoning,
        permissionMode: "accept-edits",
        tools: [],
        roots: [],
        destinations: [],
        credentialRefs: [],
      },
    },
  });
}

export function activateMaintenance(
  api: PluginApi,
  db: Db,
  access: Access,
  override?: MaintenanceResolver,
) {
  const core = api.experimental_botSubmissions?.scheduled;
  const memory = api.experimental_botSources?.maintenanceMemory;
  const service = registerBotMaintenance(api, db, override ?? resolve);

  function reviewAccess(e: EvidenceScope, action: Action) {
    if (!core) return changed();
    const turn = approvedModel(db, access, core, e.ownerId, e);

    const policy =
      action === "cleanup" ? (memory?.read(e, null)?.policy ?? changed()) : 0;

    const binding: Binding = {
      evidence: e,
      scope: scopeOf(e),
      approval: hash(
        e,
        turn.model,
        turn.grants,
        turn.hostId,
        turn.route.hostIdentity,
        turn.route.storeId,
        turn.reasoning,
        turn.grant.sessionId,
      ),
      name: turn.grant.accountLabel,
      policy,
    };

    return { binding, turn };
  }

  function saved(id: string) {
    const row = db
      .prepare<[string], { binding: string; revision: string; policy: string }>(
        "SELECT binding,revision,policy FROM bot_upkeep_bindings WHERE automation=?",
      )
      .get(id);

    return row
      ? {
          binding: JSON.parse(row.binding) as Binding,
          revision: row.revision,
          review: reviewed.parse(JSON.parse(row.policy)),
        }
      : null;
  }

  function resolve(id: string, action: Action, revision: string) {
    const stored = saved(id);

    if (
      !stored ||
      stored.revision !== revision ||
      stored.review.action !== action ||
      !core
    )
      return null;
    const { binding, review } = stored;
    const e = binding.evidence;
    const scope = binding.scope;

    const current = () => {
      try {
        const live = privateScope(api, db, e, e.ownerId, e.workspaceId);

        return (
          service.scheduled(id)?.revision === revision &&
          getAutomation(db, id)?.enabled === true &&
          isDeepStrictEqual(saved(id), stored) &&
          isDeepStrictEqual(reviewAccess(live, action).binding, binding)
        );
      } catch {
        return false;
      }
    };

    if (!current()) return null;
    let pending: Reservation | undefined;
    let cursor: string | null = null;

    function page(): Changes {
      if (action === "ranking") return listRanking(api, db, access, e);
      const data = memory?.read(e, cursor);

      if (!data || data.policy !== binding.policy) return changed();

      return { action: "cleanup", groups: data.groups };
    }

    function live(snapshot: Manifest) {
      if (
        !current() ||
        !isDeepStrictEqual(snapshot.review, review) ||
        !isDeepStrictEqual(snapshot.scope, scope)
      )
        return false;
      const next = selectPage(page(), cursor, Date.now());

      return typeof next !== "string" && isDeepStrictEqual(next, snapshot.page);
    }

    const owners: MaintenanceOwners = {
      async read(_slot, after) {
        if (!current()) return "revoked";

        if (
          db
            .prepare(
              "SELECT 1 FROM automation_runs WHERE trigger='manual' AND status='running'",
            )
            .get()
        )
          return "manual";
        cursor = after;

        return page();
      },
      async check(snapshot, phase) {
        if (!live(snapshot)) return false;

        if (phase === "retain") return true;

        if (!pending) {
          if (phase !== "prepare") return false;
          const { turn } = reviewAccess(e, action);

          const { accountId } = turn.model;

          if (
            !isDeepStrictEqual(
              await service.text.pin(accountId),
              review.account,
            ) ||
            !live(snapshot)
          )
            return false;
          pending = await reservePrivateText(
            turn.core.upkeep ?? changed(),
            e,
            turn,
            id,
            e.assignmentRevision,
            action,
            snapshot.attemptId,
            review.timezone,
            hash(snapshot),
            hash(action, snapshot.page.prompt),
            () => live(snapshot),
          );
        }

        return pending.current() && (phase !== "handoff" || pending.admit());
      },
      async settle(_, outcome) {
        pending?.settle(outcome);
      },
      async stage(snapshot, changes, active) {
        if (action !== "cleanup" || !active() || !live(snapshot))
          return "conflict";
        const fresh = () => active() && live(snapshot);

        return memory?.stage(e, binding.policy, changes, fresh) ?? "conflict";
      },
    };

    return { scope, owners };
  }

  api.rpc.register(
    upkeepContract,
    {
      async botUpkeep(input, ctx) {
        const { target, action, command } = input;
        const { ownerKey, sessionId } = verifiedBotOwner(ctx, true);
        const user = ctx.experimental_callerUser?.userId ?? changed();
        const e = privateScope(api, db, target, user, ownerKey);
        const id = idFor(e, action);
        const row = saved(id);
        const current = service.scheduled(id);

        if (
          row &&
          (row.binding.evidence.ownerId !== user ||
            row.binding.evidence.workspaceId !== ownerKey)
        )
          return changed();

        function state(proposed: ReturnType<typeof show> | null = null) {
          const on = saved(id);

          const last = db
            .prepare<[string], { status: string }>(
              "SELECT status FROM bot_maintenance_slots WHERE revision=? ORDER BY rowid DESC LIMIT 1",
            )
            .get(on?.revision ?? "");

          return {
            active: on ? show(on.review, on.binding.name) : null,
            proposed,
            status: status.parse(
              on ? (last?.status ?? "checking") : "disabled",
            ),
          };
        }

        if (command === "status") return state();

        if (command === "disable") {
          if (!row || row.revision !== input.revision) return changed();
          db.transaction(() => {
            service.configure(
              row.binding.scope,
              action,
              row.revision,
              hash(row.revision, "disabled"),
              null,
            );
            db.prepare(
              "DELETE FROM bot_upkeep_bindings WHERE automation=?",
            ).run(id);
            db.prepare(
              "UPDATE automations SET enabled=0,next_run_at=NULL WHERE id=?",
            ).run(id);
          }).immediate();

          return state();
        }

        const { time, timezone, weekday } = input;
        const { binding, turn } = reviewAccess(e, action);
        const account = await service.text.pin(turn.model.accountId);

        if (
          verifiedBotOwner(ctx, true).sessionId !== sessionId ||
          !isDeepStrictEqual(
            reviewAccess(privateScope(api, db, target, user, ownerKey), action)
              .binding,
            binding,
          )
        )
          return changed();

        const revision = hash(
          binding,
          action,
          time,
          timezone,
          weekday,
          account,
          current?.revision ?? null,
        );

        const review: Review = {
          action,
          automationId: id,
          revision,
          account,
          hostId: turn.hostId,
          model: turn.model.model,
          time,
          weekday,
          timezone,
        };

        const proposed = show(review, binding.name);

        if (command === "preview") return state(proposed);

        if (revision !== input.revision || getRunningAutomationRun(db, id))
          return changed();

        const trigger = {
          triggerType: "schedule" as const,
          ...weeklySchedule(review),
        };

        db.transaction(() => {
          service.configure(
            binding.scope,
            action,
            current?.revision ?? null,
            revision,
            review,
          );

          if (!getAutomation(db, id))
            createAutomation(db, {
              id,
              projectId: e.projectId,
              name:
                action === "cleanup"
                  ? "Review changed memories"
                  : "Rank private suggestions",
              enabled: false,
              trigger,
              runMode: "agent",
              origin: "human",
              createdByThreadId: null,
              nextRunAt: null,
              execution: {
                mode: "agent",
                providerId: "codex",
                model: review.model,
                prompt: "Private upkeep",
                reasoningLevel: "medium",
                permissionMode: "accept-edits",
                environment: {
                  type: "host",
                  hostId: turn.hostId,
                  workspace: { type: "personal" },
                },
              },
            });
          else if (!current) return changed();
          db.prepare(
            "UPDATE automations SET bot_action=?,enabled=1,next_run_at=?,trigger_config=? WHERE id=?",
          ).run(
            "upkeep:" + revision,
            proposed.next[0],
            JSON.stringify(trigger),
            id,
          );
          db.prepare(
            "INSERT OR REPLACE INTO bot_upkeep_bindings(automation,owner,binding,revision,policy) VALUES(?,?,?,?,?)",
          ).run(
            id,
            user,
            JSON.stringify(binding),
            revision,
            JSON.stringify(review),
          );
        }).immediate();

        return state();
      },
    },
    { experimental_discoverable: false },
  );

  return service;
}
