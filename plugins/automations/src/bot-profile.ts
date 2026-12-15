import { randomUUID } from "node:crypto";
import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext,
  ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import type { BotsReader } from "./bots.js";
import type { Db } from "./data.js";
import {
  profileContract,
  proposalSchema,
  type ProfileCommand,
} from "./bot-profile-contract.js";
import {
  listProfiles,
  applyProfile,
  readReceipt,
} from "./bot-profile-store.js";
import { recipePackage } from "./bot-recipes.js";
import { inspectProfileSource } from "./profile-package.js";
import { publishAutomationChange } from "./realtime.js";

export function verifiedBotOwner(
  ctx: ExperimentalPluginRpcHandlerContext,
  admin = false,
) {
  const session = ctx.experimental_humanActionContext;

  if (
    ctx.experimental_signal.aborted ||
    ctx.experimental_caller.kind !== "client" ||
    ctx.callerSurface === "agent" ||
    ctx.callerSurface === "plugin" ||
    (admin && ctx.callerSurface !== "app") ||
    ctx.experimental_callerUser?.role !== "owner" ||
    !ctx.experimental_callerUser.userId ||
    !session?.sessionId ||
    !session.ownerInteractive ||
    !session.ownerKey ||
    !Number.isFinite(session.expiresAt) ||
    session.expiresAt <= Date.now() ||
    (admin && !session.ownerAdminInteractive)
  ) {
    throw new Error(
      "Verify this device in Settings → Bot access. Administration requires an owner app.",
    );
  }

  return session;
}

const reviewActions = new Set<ProfileCommand["action"]>([
  "pause",
  "resume",
  "pauseAssignment",
  "resumeAssignment",
  "pauseProject",
  "resumeProject",
]);

export const starterMigration =
  "CREATE TABLE bot_profile_starters (profile_id TEXT PRIMARY KEY REFERENCES bot_profiles(id),recipe_id INTEGER NOT NULL,version INTEGER NOT NULL,package_digest TEXT NOT NULL, manifest TEXT NOT NULL);";

export function registerProfiles(api: PluginApi, db: Db, bots: BotsReader) {
  const origin = db.prepare<[string], { recipeId: number; version: number }>(
    "SELECT recipe_id recipeId,version FROM bot_profile_starters WHERE profile_id=?",
  );

  const registration = randomUUID();
  api.experimental_botSources?.registerWorkProfiles?.(
    (workspace, appProjectId) =>
      listProfiles(
        db,
        workspace,
        new Set([appProjectId]),
        appProjectId,
      ).flatMap((profile) => {
        const link = profile.assignments.find(
          (a) => a.projectId === appProjectId && a.state === "active",
        );

        if (!link || profile.state !== "active") return [];

        return [
          {
            appProjectId,
            id: profile.profileId,
            name: link.pinnedRole?.name ?? profile.name,
            revision: JSON.stringify([
              profile.revision,
              link.assignmentId,
              link.generation,
              link.revision,
              link.roleRevision,
            ]),
          },
        ];
      }),
  );

  function learning(
    ctx: ExperimentalPluginRpcHandlerContext,
    projectId: string,
  ) {
    const sources = api.experimental_botSources;
    const principalId = ctx.experimental_callerUser?.userId;

    if (
      !principalId ||
      !sources?.learningRegistration ||
      sources.checkScope({
        principalId,
        projectId,
        operation: "memory.read",
        hostId: "coordinator",
      }) !== "allowed"
    )
      return null;

    return sources.learningRegistration();
  }

  async function projects() {
    const items = await api.sdk.projects.list({ includePersonal: true });

    return items.map((p) => ({
      id: p.id,
      name: p.name,
      hosts: [...new Set(p.sources.map((s) => s.hostId))],
    }));
  }

  function checkThread(
    threadId: string,
    ctx: ExperimentalPluginRpcHandlerContext,
  ) {
    if (
      api.experimental_team?.getThreadOwnerUserId(threadId) !==
      ctx.experimental_callerUser?.userId
    )
      throw new Error("Open this draft in its original private chat.");
  }

  const handlers: ExperimentalPluginRpcHandlersWithContext<
    typeof profileContract
  > = {
    async bot_profiles_list({ projectId }, ctx) {
      const viewer = verifiedBotOwner(ctx);
      const available = await projects();
      const allowed = new Set(available.map((p) => p.id));

      if (projectId !== null && !allowed.has(projectId))
        throw new Error("Select an available project.");
      const { jobs, sources } = await bots.inventory(projectId);
      const { ownerKey, ownerAdminInteractive: admin } = verifiedBotOwner(ctx);

      if (ownerKey !== viewer.ownerKey)
        throw new Error("Owner changed. Review again.");

      return {
        version: 1,
        ownerKey,
        registration,
        admin,
        learning: admin
          ? available.flatMap(({ id: projectId }) => {
              const registration = learning(ctx, projectId);

              return registration ? [{ projectId, registration }] : [];
            })
          : [],
        projects: available,
        sources,
        jobs: jobs.filter((job) => allowed.has(job.projectId)),
        profiles: listProfiles(db, ownerKey, allowed, projectId).map(
          (profile) => {
            const starter = origin.get(profile.profileId);

            return starter ? { ...profile, starter } : profile;
          },
        ),
        drafts: db
          .prepare<
            [string, number],
            { draftId: string; projectId: string; name: string }
          >(
            "SELECT id draftId,project_id projectId,name FROM bot_profile_drafts WHERE owner=? AND expires_at>? AND accepted_by IS NULL ORDER BY expires_at DESC",
          )
          .all(ownerKey, Date.now())
          .filter(
            (d) =>
              allowed.has(d.projectId) &&
              (projectId === null || projectId === d.projectId),
          ),
      };
    },
    async bot_profile_share_draft({ registration: expected, draft }, ctx) {
      const owner = verifiedBotOwner(ctx).ownerKey;

      if (
        expected !== registration ||
        !(await projects()).some((p) => p.id === draft.projectId) ||
        verifiedBotOwner(ctx).ownerKey !== owner
      )
        throw new Error("Review this draft again.");
      const encoded = JSON.stringify(draft);

      const created = db
        .prepare(
          "INSERT INTO bot_profile_drafts VALUES(?,?,?,?,?,?,NULL) ON CONFLICT(owner,id) DO NOTHING",
        )
        .run(
          owner,
          draft.draftId,
          draft.projectId,
          draft.role.name,
          encoded,
          Date.now() + 86400000,
        );

      if (
        !created.changes &&
        !db
          .prepare(
            "SELECT 1 FROM bot_profile_drafts WHERE owner=? AND id=? AND draft=? AND expires_at>? AND accepted_by IS NULL",
          )
          .get(owner, draft.draftId, encoded, Date.now())
      )
        throw new Error("Draft changed. Review it again.");
      publishAutomationChange(api, draft.projectId, "bot-profiles-changed");

      return { draftId: draft.draftId };
    },
    async bot_profile_open_draft({ draftId }, ctx) {
      const owner = verifiedBotOwner(ctx, true).ownerKey;
      const available = await projects();

      const row = db
        .prepare<
          [string, string, number],
          { draft: string; projectId: string }
        >(
          "SELECT draft,project_id projectId FROM bot_profile_drafts WHERE owner=? AND id=? AND expires_at>? AND accepted_by IS NULL",
        )
        .get(owner, draftId, Date.now());

      if (
        !row ||
        !available.some((p) => p.id === row.projectId) ||
        verifiedBotOwner(ctx, true).ownerKey !== owner
      )
        throw new Error("Draft unavailable.");

      return profileContract.bot_profile_open_draft.output.parse(
        JSON.parse(row.draft),
      );
    },
    async bot_profile_defaults({ projectId }, ctx) {
      verifiedBotOwner(ctx);

      if (!(await projects()).some((p) => p.id === projectId))
        throw new Error("Project unavailable.");

      const defaults = await api.sdk.projects.defaultExecutionOptions({
        projectId,
      });

      verifiedBotOwner(ctx);

      return defaults;
    },
    bot_profile_receipt({ requestId }, ctx) {
      return (
        readReceipt(db, verifiedBotOwner(ctx).ownerKey, requestId)?.receipt ??
        null
      );
    },
    bot_profile_proposal({ threadId }, ctx) {
      verifiedBotOwner(ctx);
      checkThread(threadId, ctx);

      const proposal = db
        .prepare<
          [string, string, number],
          { draft: string; proposalId: string; projectId: string }
        >(
          "SELECT draft,id proposalId,project_id projectId FROM bot_profile_proposals WHERE thread_id=? AND owner=? AND expires_at>? AND accepted_by IS NULL",
        )
        .get(threadId, ctx.experimental_callerUser!.userId, Date.now());

      if (!proposal) return null;

      return {
        ...proposalSchema.parse(JSON.parse(proposal.draft)),
        proposalId: proposal.proposalId,
        projectId: proposal.projectId,
      };
    },
    async bot_profile_apply(
      { command, requestId, registration: expected },
      ctx,
    ) {
      const admin = !reviewActions.has(command.action);
      const owner = verifiedBotOwner(ctx, admin).ownerKey;

      if (readReceipt(db, owner, requestId))
        return applyProfile(db, owner, requestId, command, new Set());

      if (expected !== registration)
        return { ok: false, reason: "changed", profileId: null };

      const starter = command.action === "create" ? command.starter : undefined;

      if (starter && command.action === "create" && command.proposalId)
        return { ok: false, reason: "changed", profileId: null };

      const [available, inventory, source] = await Promise.all([
        projects(),
        command.action === "bind"
          ? bots.inventory(command.assignment.projectId)
          : null,
        starter
          ? inspectProfileSource({
              kind: "package",
              text: JSON.stringify(recipePackage(starter.recipeId)),
            })
          : null,
      ]);

      const allowed = new Set(available.map((p) => p.id));

      if (
        command.action === "bind" &&
        !inventory?.jobs.some(
          (j) =>
            j.source === command.job.source &&
            j.sourceId === command.job.sourceId &&
            j.projectId === command.assignment.projectId &&
            j.registration === command.job.registration,
        )
      ) {
        return { ok: false, reason: "unavailable", profileId: null };
      }

      if ("local" in command && command.local.hostId !== null) {
        const projectId =
          command.action === "edit"
            ? command.assignment.projectId
            : command.projectId;

        if (
          !available
            .find((p) => p.id === projectId)
            ?.hosts.includes(command.local.hostId)
        )
          return { ok: false, reason: "unavailable", profileId: null };
      }

      if (command.action === "create" && command.proposalId) {
        const row = db
          .prepare<[string], { thread: string; owner: string }>(
            "SELECT thread_id thread,owner FROM bot_profile_proposals WHERE id=?",
          )
          .get(command.proposalId);

        if (!row || row.owner !== ctx.experimental_callerUser?.userId)
          return { ok: false, reason: "stale", profileId: null };
        checkThread(row.thread, ctx);
      }

      if (verifiedBotOwner(ctx, admin).ownerKey !== owner)
        throw new Error("Owner changed. Review again.");

      if (
        command.action === "create" &&
        command.automaticLearning &&
        learning(ctx, command.projectId) !== command.automaticLearning
      )
        return { ok: false, reason: "changed", profileId: null };

      const result = db
        .transaction(() => {
          const saved = applyProfile(db, owner, requestId, command, allowed);

          if (starter && source && saved.ok && saved.profileId) {
            if (starter.version !== source.manifest.revision)
              throw new Error("Review this starter again.");
            db.prepare(
              "INSERT INTO bot_profile_starters VALUES (?,?,?,?,?) ON CONFLICT(profile_id) DO NOTHING",
            ).run(
              saved.profileId,
              starter.recipeId,
              starter.version,
              source.packageDigest,
              source.text,
            );
          }

          return saved;
        })
        .immediate();

      if (result.ok) publishAutomationChange(api, "", "bot-profiles-changed");

      return result;
    },
  };

  api.rpc.register(profileContract, handlers, {
    experimental_discoverable: false,
  });
  api.agents.registerTool({
    name: "omnyo_propose_bot",
    description:
      "Only for an explicit human request to create a reusable bot in this chat. Propose a short role for private review. Suggest only listed reads with their purpose. Leave reads out if the source is unclear. Never copy history or secrets. No job, access or profile is created. For a one-off request stay in chat.",
    parameters: proposalSchema,
    execute(input, ctx) {
      const team = api.experimental_team;
      const owner = team?.getThreadOwnerUserId(ctx.threadId);

      if (
        ctx.signal.aborted ||
        !owner ||
        !team
          ?.listMembers()
          .some((m) => m.role === "owner" && m.userId === owner)
      )
        throw new Error("Use an owner chat to propose a bot.");
      db.prepare(`INSERT INTO bot_profile_proposals VALUES(?,?,?,?,?,?,NULL)
       ON CONFLICT(thread_id) DO UPDATE SET id=excluded.id,project_id=excluded.project_id,owner=excluded.owner,draft=excluded.draft,expires_at=excluded.expires_at,accepted_by=NULL`).run(
        ctx.threadId,
        ctx.projectId,
        randomUUID(),
        owner,
        JSON.stringify(input),
        Date.now() + 86400000,
      );
      api.realtime.publish(
        "automations",
        { kind: "bot-proposal", threadId: ctx.threadId },
        { userIds: [owner] },
      );

      return "The owner can review the proposal in this chat for 24 hours. Nothing was activated.";
    },
  });
}
