import {
  defineRpcContract,
  type PluginApi,
  type ExperimentalPluginRpcHandlerContext as Caller,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { Db } from "../data.js";
import type { BotMaintenance } from "../bot-maintenance.js";
import { privateScope, type Access } from "../bot-upkeep.js";
import { verifiedBotOwner } from "../bot-profile.js";
import { scopeKey } from "../bot-suggestions.js";
import { target } from "../bot-suggestion-contract.js";
import { discoveryEngine } from "./engine.js";
import type { OnDiscoveryObservation } from "./runtime.js";
import {
  checksOnly,
  digest,
  mandateSchema,
  weeklySchema,
  type Mandate,
} from "./policy.js";
import { role, unavailable, type JobScope } from "./sources.js";
import { getRule } from "./store.js";
import { previewDiscovery } from "./preview.js";
import { requireOwner } from "./subscriptions.js";
import { createDiscoveryService } from "./service.js";

export type { OnDiscoveryObservation } from "./runtime.js";

const key = z.strictObject({ target });

const commands = key.extend({
  mandate: mandateSchema,
  change: z.enum(["save", "enable", "replace", "pause", "stop"]),
});

const rule = z.strictObject({
  id: z.string(),
  version: z.int(),
  revision: z.int(),
  state: z.enum(["disabled", "active", "paused", "stopping"]),
  changedAt: z.int(),
  nextAt: z.int().nullable(),
  mandate: mandateSchema,
});

const preview = z.strictObject({
  dates: z.array(z.int()),
  reads: z.int(),
  maxReads: z.int(),
  starts: z.union([z.literal(0), z.literal(1)]),
  delivery: z.enum(["empty", "quiet", "private"]),
  omissions: z.array(z.string()),
  proposals: z.array(
    z.object({
      operation: mandateSchema.shape.sources.element.shape.operation,
      filter: z.string(),
      limit: z.int(),
    }),
  ),
  reasons: z.array(
    z.object({
      fact: z.string(),
      reason: z.string().nullable(),
      missingRead: z.string().nullable(),
    }),
  ),
});

const activity = z.object({
  lastAt: z.int().nullable(),
  reads: z.int(),
  starts: z.int(),
  status: z.string(),
  remaining: z.int().nullable(),
  reset: z.int().nullable(),
  coverage: z.array(z.string()),
  owners: z.array(z.string()),
  evidence: z.array(z.string()),
  held: z.boolean(),
});

const proposal = commands.omit({ target: true }).extend({
  current: rule.nullable(),
  id: z.string(),
  dates: z.array(z.int()),
  version: z.int(),
  reviewedAt: z.int(),
  key: z.string(),
  weeklyKey: z.string().nullable(),
});

export const discoveryContract = defineRpcContract({
  botDiscovery: {
    input: z.discriminatedUnion("command", [
      key.extend({ command: z.literal("view"), timezone: z.string().max(80) }),
      key.extend({
        command: z.literal("once"),
        mandate: mandateSchema,
        requestId: z.uuid(),
      }),
      commands.extend({ command: z.literal("review") }),
      commands.extend({
        command: z.literal("apply"),
        proof: z.string(),
        weeklyKey: z.string().nullable(),
      }),
    ]),
    output: z.discriminatedUnion("state", [
      z.strictObject({
        state: z.literal("ready"),
        current: rule.nullable(),
        draft: mandateSchema,
        lunaBinding: z.string().length(64).nullable(),
        availableSources: z.array(mandateSchema.shape.sources.element),
        example: preview,
        activity: activity.nullable(),
        weekly: weeklySchema.nullable(),
      }),
      z.strictObject({ state: z.literal("unavailable") }),
      z.strictObject({ state: z.literal("saved") }),
      z.strictObject({ state: z.literal("review"), proposal }),
      z.strictObject({ state: z.literal("once"), result: preview }),
    ]),
  },
});

export async function registerDiscovery(
  api: PluginApi,
  db: Db,
  access: Access,
  maintenance: BotMaintenance,
  hook?: OnDiscoveryObservation,
  jobScope?: JobScope,
) {
  const engine = discoveryEngine(api, db, access, maintenance, hook, jobScope);
  const { runtime, source, now, bind, stop, included } = engine;

  function manage(ctx: Caller, m: Mandate) {
    requireOwner(ctx, m, now());

    return m.sources.every(
      (s) =>
        api.experimental_botSources?.checkScope({
          projectId: s.projectId,
          principalId: m.ownerId,
          hostId: "coordinator",
          operation: "bot_access_list",
        }) === "allowed",
    );
  }

  const service = createDiscoveryService(db, {
    runtime,
    controls: { now, mayManage: manage, bind, stop, included },
    due: engine.due,
    once: {
      now,
      authorize: (ctx, m) =>
        manage(ctx, m) && m.sources.every((s) => source.authorized(m, s)),
      async reserve(m, id, deadline) {
        return engine.once(m, id, deadline);
      },
      resolve: (m, ref) => source.find(m, ref)?.item ?? null,
    },
    invalidate() {
      return [];
    },
    usage() {
      return null;
    },
    async reconcile(id, receipt) {
      const old = db
        .prepare<[string, string], { calls: number; reads: number }>(
          "SELECT reads,calls FROM bot_discovery_runs WHERE mandate=? AND receipt=?",
        )
        .get(id, receipt);

      if (!old) return null;

      return {
        status: old.calls ? "held" : "partial",
        reads: old.reads,
        calls: old.calls,
      };
    },
  });

  await service.recover();
  api.rpc.register(
    discoveryContract,
    {
      async botDiscovery(input, ctx) {
        const { ownerKey, sessionId } = verifiedBotOwner(ctx, true);
        const user = ctx.experimental_callerUser?.userId ?? unavailable();
        const scope = privateScope(api, db, input.target, user, ownerKey);
        const id = "discovery-" + scopeKey(scope);
        const existing = getRule(db, id);

        function verify() {
          return (
            verifiedBotOwner(ctx, true).sessionId === sessionId &&
            role(privateScope(api, db, input.target, user, ownerKey)) ===
              role(scope)
          );
        }

        const subject = {
          ownerId: user,
          workspaceId: ownerKey,
          roleRevision: role(scope),
          botId: scope.profileId,
        };

        requireOwner(ctx, subject, now());

        if (input.command === "view") {
          const sources = source.describe(scope);

          if (!existing && !sources.length)
            return { state: "unavailable" as const };
          const current = existing ? service.detail(ctx, id) : null;

          const template = {
            ...checksOnly,
            ...subject,
            mode: "specialist" as const,
            goal: "Look for release blockers",
            success:
              "Flag failed checks and stale Work items for private review.",
            questions: ["What could block the next release?"],
            exclusions: ["No edits, posts or delegation"],
            timezone: input.timezone,
            sources,
          };

          const draft = mandateSchema.parse(existing?.mandate ?? template);
          const weekly = await engine.weekly(draft);

          if (!verify() || getRule(db, id)?.version !== existing?.version)
            return unavailable();
          const sample = draft.sources[0]!;

          const example = previewDiscovery(
            draft,
            {
              reads: 0,
              omitted: [],
              observations: [
                {
                  ref: {
                    sourceId: sample.id,
                    objectId: "example",
                    revision: "example",
                    token: "example",
                    obligation: "example",
                  },
                  checkedAt: now(),
                  impact: 3,
                  urgency: 2,
                  quality: 4,
                  effort: 1,
                  status: "open",
                  ownerRunId: null,
                  dueAt: null,
                  missingRead: null,
                  fact:
                    sample.operation === "github.watch"
                      ? "A release check failed."
                      : "A release task has been unchanged for seven days.",
                  signal:
                    sample.operation === "github.watch" ? "failure" : "blocked",
                },
              ],
            },
            now(),
          );

          return {
            state: "ready" as const,
            example,
            draft,
            lunaBinding: source.lunaBinding(scope),
            availableSources: sources,
            current: current?.rule ?? null,
            activity: current?.activity ?? null,
            weekly,
          };
        }

        const m = input.mandate;

        if (
          m.ownerId !== user ||
          m.workspaceId !== ownerKey ||
          m.botId !== scope.profileId ||
          m.sources.some(
            (s) =>
              s.assignmentId !== scope.assignmentId ||
              s.generation !== scope.generation ||
              s.projectId !== scope.projectId,
          )
        )
          return unavailable();

        const stopping =
          input.command !== "once" &&
          (input.change === "pause" || input.change === "stop");

        if (!stopping) {
          if (
            m.roleRevision !== role(scope) ||
            !["0 9 * * 1-5", "0 9,12 * * 1-5"].includes(m.cron) ||
            !m.sources.every((s) => source.authorized(m, s))
          )
            return unavailable();

          if (m.weekly && digest(await engine.weekly(m)) !== digest(m.weekly))
            return unavailable();

          if (!verify()) return unavailable();
        }

        if (input.command === "once") {
          const result = await service.once(ctx, m, input.requestId);

          if (!verify()) return unavailable();

          return { state: "once" as const, result };
        }

        const proposal = service.review(ctx, id, input.change, m);

        if (input.command === "review")
          return { state: "review" as const, proposal };

        if (input.proof !== proposal.key) return unavailable();
        await service.apply(ctx, proposal, input.weeklyKey);

        return { state: "saved" as const };
      },
    },
    { experimental_discoverable: false },
  );

  return service;
}
