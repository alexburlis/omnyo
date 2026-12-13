import { botTarget } from "../contract-shared";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type Database from "better-sqlite3";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  ExperimentalPluginRpcHandlersWithContext,
  ExperimentalPluginRpcCallerUser,
  PluginApi,
  TeamBotAssignment,
  TeamBotGrant,
  TeamBotRequest,
  TeamBotRuntime,
} from "@omnyo/plugin-sdk";
import type {
  botContract,
  BotGrant,
  BotReview,
  BotView,
} from "../bot-contract";
import { currentTeamMembers, type roomMembership } from "./membership";

type Dependencies = {
  api: PluginApi;
  db: Database.Database;
  membership: ReturnType<typeof roomMembership>;
  ensureProfile(user: ExperimentalPluginRpcCallerUser): void;
  requireChannelMember(
    channelId: string,
    userId: string,
  ): {
    kind: string;
    archived_at: number | null;
    slug: string | null;
    name: string | null;
  };
  appendMessage(
    input: { channelId: string; body: string; mentionText?: string },
    actorId: string,
    bot?: { profileId: string; handle: string },
  ): { value: { id: string }; publish(): void };
};

type Key = Pick<BotGrant, "grantId" | "channelId" | "revision">;

type Row = {
  id: string;
  question_id: string | null;
  digest: string;
  reply: "posted" | "declined" | "pending" | null;
};

type Release = {
  id: string;
  grant_id: string;
  revision: number;
  review_id: string;
  answer_revision: string;
  excerpt: string;
  state: "posted" | "declined" | "pending";
};

const denied = "Bot access changed. Reopen Team Chat to check your access.";

const ok = { ok: true } as const;

function deny(): never {
  throw new Error(denied);
}

function owner(ctx: Caller, admin = false) {
  const session = ctx.experimental_humanActionContext;

  return (
    ctx.experimental_caller.kind === "client" &&
    ctx.callerSurface === "app" &&
    !ctx.experimental_signal.aborted &&
    ctx.experimental_callerUser?.role === "owner" &&
    !!session?.ownerInteractive &&
    session.expiresAt > Date.now() &&
    (!admin || session.ownerAdminInteractive)
  );
}

function profile(a: TeamBotAssignment) {
  const { handle, project, routeLabel, usage } = a;

  return { ...botTarget(a), handle, project, routeLabel, usage };
}

function sourceDigest(excerpt: TeamBotRequest["excerpt"]) {
  return excerpt
    ? createHash("sha256").update(excerpt.text).digest("hex")
    : null;
}

const sourceLive = `(r.source_id IS NULL OR EXISTS (
  SELECT 1 FROM messages s WHERE s.id=r.source_id AND s.channel_id=m.channel_id
    AND s.edited_at IS NULL AND s.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM slack_message_map imported WHERE imported.message_id=s.id)
))`;

const releases = `SELECT r.id,r.grant_id,r.revision,p.review_id,p.answer_revision,p.excerpt,p.state
  FROM team_bot_replies p JOIN team_bot_requests r ON r.id=p.request_id
  JOIN messages m ON m.id=r.question_id WHERE m.deleted_at IS NULL AND m.edited_at IS NULL AND ${sourceLive}`;

export function createBotHandlers({
  api,
  db,
  membership,
  ensureProfile,
  requireChannelMember,
  appendMessage,
}: Dependencies): ExperimentalPluginRpcHandlersWithContext<typeof botContract> {
  const runtime = api.experimental_team?.bots;

  function invalidate(userIds: string[]) {
    api.realtime.publish("bot-access", { type: "changed" }, { userIds });
  }

  function readable(channelId: string, id: string, text: string) {
    return !!db
      .prepare(`SELECT 1 FROM messages m WHERE m.channel_id=? AND m.id=?
      AND m.deleted_at IS NULL AND m.edited_at IS NULL AND instr(m.body,?)>0
      AND NOT EXISTS (SELECT 1 FROM slack_message_map s WHERE s.message_id=m.id)`)
      .get(channelId, id, text);
  }

  if (runtime) {
    const dispose = runtime.bind({
      current: membership.current,
      invalidate,
      selection(grant, key, excerpt) {
        if (!grant.room) return false;
        const id = grant.room.channelId;

        return (
          !!db
            .prepare(`SELECT 1 FROM team_bot_requests r JOIN messages m ON m.id=r.question_id
          WHERE r.id=? AND r.grant_id=? AND r.revision=? AND r.member_id=? AND m.channel_id=?
          AND m.deleted_at IS NULL AND m.edited_at IS NULL AND r.source_id=? AND r.source_digest=?`)
            .get(
              key,
              grant.id,
              grant.revision,
              grant.memberId,
              id,
              excerpt.messageId,
              sourceDigest(excerpt),
            ) && readable(id, excerpt.messageId, excerpt.text)
        );
      },
      readable({ grant, messageId, text, excerpt, operationKey }) {
        if (!grant.room || !messageId) return false;
        const id = grant.room.channelId;

        return (
          !!db
            .prepare(`SELECT 1 FROM team_bot_requests r JOIN messages m ON m.id=r.question_id
          WHERE r.id=? AND r.grant_id=? AND r.revision=? AND r.member_id=? AND m.channel_id=? AND m.id=? AND m.body=?
          AND m.deleted_at IS NULL AND m.edited_at IS NULL AND r.source_id IS ? AND r.source_digest IS ?`)
            .get(
              operationKey,
              grant.id,
              grant.revision,
              grant.memberId,
              id,
              messageId,
              "@bot:" + grant.assignment.handle + " " + text,
              excerpt?.messageId ?? null,
              sourceDigest(excerpt),
            ) &&
          (!excerpt || readable(id, excerpt.messageId, excerpt.text))
        );
      },
    });

    api.onDispose(dispose);
  }

  membership.recover();

  function actor(ctx: Caller, channelId: string) {
    const user = ctx.experimental_callerUser;

    if (
      ctx.experimental_caller.kind !== "client" ||
      ctx.callerSurface !== "app" ||
      ctx.experimental_signal.aborted ||
      !user
    )
      deny();
    const roster = currentTeamMembers(api);

    if (!roster?.some((m) => m.userId === user.userId && m.role === user.role))
      deny();
    ensureProfile(user);
    membership.recover();
    const room = requireChannelMember(channelId, user.userId);

    if (room.kind === "dm" || room.archived_at !== null) deny();

    return { user, roster, roomName: room.slug ?? room.name ?? channelId };
  }

  function allowed(
    bots: TeamBotRuntime,
    g: TeamBotGrant,
    action: TeamBotGrant["operations"][number],
  ) {
    return (
      g.state === "active" &&
      g.expiresAt > Date.now() &&
      g.operations.includes(action) &&
      currentTeamMembers(api)?.some(
        (m) =>
          m.userId === g.memberId &&
          m.membershipGeneration === g.membershipGeneration,
      ) &&
      (!g.room ||
        isDeepStrictEqual(
          g.room,
          membership.current(g.room.channelId, g.memberId),
        )) &&
      bots.allows(g, action)
    );
  }

  function access(
    ctx: Caller,
    key: Key,
    action:
      | "ask"
      | "share"
      | "read"
      | "memory"
      | "schedule"
      | "declined"
      | "revoked",
    review = false,
  ) {
    const who = actor(ctx, key.channelId);

    if (
      !runtime ||
      (review && !owner(ctx)) ||
      (action === "revoked" && !owner(ctx, true))
    )
      deny();
    const admin = review || action === "revoked";

    const g = runtime
      .grants(admin ? null : who.user.userId)
      .find((g) => g.id === key.grantId && g.revision === key.revision);

    if (
      !g ||
      (!admin && g.memberId !== who.user.userId) ||
      (g.room && g.room.channelId !== key.channelId) ||
      (review && !g.room) ||
      (action !== "declined" &&
        action !== "revoked" &&
        !allowed(runtime, g, action))
    )
      deny();

    return { ...who, bots: runtime, g };
  }

  function history(g: TeamBotGrant) {
    return db
      .prepare<
        [string, number, string],
        Row
      >(`SELECT r.id,r.question_id,r.digest,p.state AS reply
      FROM team_bot_requests r LEFT JOIN team_bot_replies p ON p.request_id=r.id
      LEFT JOIN messages m ON m.id=r.question_id WHERE r.grant_id=? AND r.revision=? AND r.member_id=?
      AND ${sourceLive} AND (r.question_id IS NULL OR (m.id IS NOT NULL AND m.deleted_at IS NULL AND m.edited_at IS NULL))
      ORDER BY r.rowid DESC`)
      .all(g.id, g.revision, g.memberId);
  }

  return {
    "bots.list": ({ channelId }, ctx) => {
      const view: BotView = {
        available: false,
        admin: false,
        roomName: channelId,
        grants: [],
        profiles: [],
        members: [],
        reviews: [],
        generation: null,
      };

      if (!runtime || runtime.available?.() === false) return view;
      const { user, roster, roomName } = actor(ctx, channelId);
      const admin = owner(ctx, true);
      const reviewer = owner(ctx);
      const grants = runtime.grants(reviewer ? null : user.userId);
      view.available = true;

      if (runtime.links)
        view.handoffs = runtime.links(channelId, reviewer ? null : user.userId);
      view.roomName = roomName;
      view.admin = admin;

      if (reviewer)
        view.reviewExpiresAt = ctx.experimental_humanActionContext!.expiresAt;

      if (admin) {
        view.profiles = runtime.assignments().map(profile);
        view.generation =
          membership.current(channelId, user.userId)?.generation ?? null;
        view.members = roster.map((m) => ({
          id: m.userId,
          generation: m.membershipGeneration,
          epoch: membership.current(channelId, m.userId)?.epoch ?? null,
        }));
      }

      for (const grant of grants) {
        if (grant.room && grant.room.channelId !== channelId) continue;

        if (grant.state === "active" && grant.expiresAt <= Date.now()) {
          runtime.withdraw(grant, "expired");
          continue;
        }

        const live = allowed(runtime, grant, "read");

        if (admin || (grant.memberId === user.userId && live)) {
          const {
            memberId,
            revision,
            expiresAt,
            lastUsedAt,
            context,
            operations,
            issuedBy,
          } = grant;

          view.grants.push({
            grantId: grant.id,
            channelId,
            revision,
            profile: profile(grant.assignment),
            memberId,
            expiresAt,
            lastUsedAt,
            context,
            operations,
            issuedBy,
            ...(live &&
              grant.room &&
              operations.includes("schedule") &&
              runtime.slots && {
                slots: runtime.slots(grant),
              }),
            scope: grant.room ? "room" : "personal",
            state: grant.state === "active" && !live ? "held" : grant.state,
          });
        }
      }

      if (reviewer) {
        for (const row of db
          .prepare<[], Release>(releases + " AND p.state='pending'")
          .all()) {
          const g = grants.find(
            (g) => g.id === row.grant_id && g.revision === row.revision,
          );

          if (
            !g ||
            g.room?.channelId !== channelId ||
            !allowed(runtime, g, "share") ||
            !runtime.releasable(g, row.id, row.answer_revision, row.excerpt)
          )
            continue;
          view.reviews.push({
            handle: g.assignment.handle,
            project: g.assignment.project,
            memberId: g.memberId,
            expiresAt: g.expiresAt,
            channelId,
            grantId: g.id,
            revision: g.revision,
            roomName,
            reviewId: row.review_id,
            requestId: row.id,
            excerpt: row.excerpt,
          });
        }
      }

      return view;
    },
    "bots.grant": (input, ctx) => {
      if (!runtime || !owner(ctx, true)) deny();
      const { roster } = actor(ctx, input.channelId);

      const assignment = runtime
        .assignments()
        .find((a) => isDeepStrictEqual(botTarget(a), input.target));

      const { memberId, membershipGeneration, operations, context, expiresAt } =
        input;

      const room = input.room
        ? { channelId: input.channelId, ...input.room }
        : null;

      if (
        !assignment ||
        !roster.some(
          (m) =>
            m.userId === memberId &&
            m.membershipGeneration === membershipGeneration,
        ) ||
        (room &&
          !isDeepStrictEqual(
            room,
            membership.current(input.channelId, memberId),
          )) ||
        (!room &&
          (context !== "question" ||
            operations.some((x) => x === "share" || x === "schedule"))) ||
        !operations.includes("read") ||
        (operations.includes("schedule") && !operations.includes("ask")) ||
        (operations.includes("handoff") &&
          (!room || context !== "selected" || !operations.includes("ask"))) ||
        new Set(operations).size !== operations.length ||
        expiresAt <= Date.now() ||
        !owner(ctx, true)
      )
        deny();
      runtime.issue(
        {
          assignment,
          memberId,
          membershipGeneration,
          room,
          operations,
          context,
          expiresAt,
        },
        input.reviewId,
        ctx,
      );

      return ok;
    },
    "bots.withdraw": (input, ctx) => {
      const { g, bots } = access(ctx, input, input.reason);
      bots.withdraw(g, input.reason);

      return ok;
    },
    "bots.facts": (input, ctx) => {
      const { g, bots } = access(ctx, input, "memory");

      if (!bots.facts) deny();

      return bots.facts(g, input.change);
    },
    "bots.reviewSlot": (input, ctx) => {
      const { g, bots } = access(ctx, input, "schedule", true);

      if (!owner(ctx, true) || !bots.decideSlot) deny();
      bots.decideSlot(g, input.slot, input.approve, ctx);

      return ok;
    },
    "bots.ask": async (input, ctx) => {
      const { g, bots, user } = access(ctx, input, "ask");
      const { body, excerpt, channelId, reviewId } = input;

      if (input.handoff) {
        const { targets } = input.handoff;

        if (
          !g.room ||
          !excerpt ||
          !allowed(bots, g, "handoff") ||
          new Set(targets).size !== targets.length ||
          targets.some(
            (id) =>
              bots
                .grants(g.memberId)
                .filter(
                  (t) =>
                    t.assignment.assignmentId === id &&
                    t.assignment.profileId !== g.assignment.profileId &&
                    t.assignment.projectId === g.assignment.projectId &&
                    isDeepStrictEqual(t.room, g.room) &&
                    allowed(bots, t, "ask") &&
                    allowed(bots, t, "read") &&
                    allowed(bots, t, "handoff"),
                ).length !== 1,
          )
        )
          deny();
      }

      const prefix = "@bot:" + g.assignment.handle + " ";
      const text = body.slice(prefix.length);

      if (
        !isDeepStrictEqual(input.target, botTarget(g.assignment)) ||
        !body.startsWith(prefix) ||
        (input.runAt !== undefined &&
          (!g.room ||
            !allowed(bots, g, "schedule") ||
            !bots.proposeSlot ||
            excerpt ||
            input.fact ||
            input.runAt <= Date.now() ||
            input.runAt >= g.expiresAt)) ||
        (input.fact &&
          (!allowed(bots, g, "memory") ||
            !bots.facts?.(g).some((f) => isDeepStrictEqual(f, input.fact)))) ||
        !text.trim() ||
        /@bot:/iu.test(text) ||
        (excerpt &&
          (!g.room ||
            g.context !== "selected" ||
            !readable(channelId, excerpt.messageId, excerpt.text)))
      )
        deny();

      const digest = createHash("sha256")
        .update(JSON.stringify(input))
        .digest("hex");

      const claimed = db
        .transaction(() => {
          const prior = db
            .prepare<[string, string], Row>(
              "SELECT id,digest FROM team_bot_requests WHERE member_id=? AND review_id=?",
            )
            .get(user.userId, reviewId);

          if (prior) {
            if (prior.digest !== digest) deny();

            return { id: prior.id };
          }

          if (!allowed(bots, g, "ask")) deny();

          const posted = g.room
            ? appendMessage({ channelId, body, mentionText: text }, user.userId)
            : null;

          const id = randomUUID();
          db.prepare(
            "INSERT INTO team_bot_requests VALUES (?,?,?,?,?,?,?,?,?)",
          ).run(
            id,
            user.userId,
            reviewId,
            g.id,
            g.revision,
            digest,
            posted?.value.id ?? null,
            excerpt?.messageId ?? null,
            sourceDigest(excerpt),
          );

          const request: TeamBotRequest = {
            operationKey: id,
            ...(input.fact && { fact: input.fact }),
            grant: g,
            messageId: posted?.value.id ?? null,
            ...(input.handoff && { handoff: input.handoff }),
            text,
            excerpt,
          };

          if (input.runAt !== undefined) {
            if (!bots.proposeSlot) deny();
            bots.proposeSlot(request, input.runAt);
          }

          return { id, posted, request };
        })
        .immediate();

      if ("request" in claimed && claimed.request) {
        claimed.posted?.publish();

        try {
          if (input.runAt === undefined) await bots.submit(claimed.request);
        } catch {
          throw new Error(
            "Submission unconfirmed. Check your private conversation before retrying.",
          );
        }

        access(ctx, input, "read");
      }

      return { requestId: claimed.id };
    },
    "bots.history": (key, ctx) => {
      const { g, bots } = access(ctx, key, "read");

      return history(g).map((r) => ({
        requestId: r.id,
        reply: r.reply,
        result: bots.result(g, r.id),
      }));
    },
    "bots.release": (input, ctx) => {
      const { g, bots } = access(ctx, input, "share");

      if (!g.room || !history(g).some((r) => r.id === input.requestId)) deny();
      const { requestId, answerRevision, excerpt } = input;
      const result = bots.result(g, requestId);

      if (
        result.state !== "answered" ||
        result.revision !== answerRevision ||
        !result.text.includes(excerpt) ||
        !excerpt.trim() ||
        !bots.releasable(g, requestId, answerRevision, excerpt)
      )
        deny();

      const saved = db
        .prepare(`INSERT INTO team_bot_replies(request_id,answer_revision,excerpt,review_id,state)
        VALUES (?,?,?,?,'pending') ON CONFLICT(request_id) DO NOTHING`)
        .run(requestId, answerRevision, excerpt, randomUUID());

      if (
        !saved.changes &&
        !db
          .prepare(
            "SELECT 1 FROM team_bot_replies WHERE request_id=? AND answer_revision=? AND excerpt=?",
          )
          .get(requestId, answerRevision, excerpt)
      )
        deny();
      invalidate([g.memberId, g.issuedBy]);

      return ok;
    },
    "bots.decide": (input, ctx) => {
      const { g, bots, user, roomName } = access(ctx, input, "share", true);
      const { decision, ...review } = input;

      const posted = db
        .transaction(() => {
          const row = db
            .prepare<[string], Release>(releases + " AND p.review_id=?")
            .get(input.reviewId);

          if (!row) deny();

          const expected: BotReview = {
            handle: g.assignment.handle,
            project: g.assignment.project,
            memberId: g.memberId,
            expiresAt: g.expiresAt,
            channelId: input.channelId,
            grantId: row.grant_id,
            revision: row.revision,
            roomName,
            requestId: row.id,
            reviewId: row.review_id,
            excerpt: row.excerpt,
          };

          if (!isDeepStrictEqual(review, expected)) deny();
          const state = decision === "post" ? "posted" : "declined";

          if (row.state === state) return null;

          if (
            row.state !== "pending" ||
            !allowed(bots, g, "share") ||
            !bots.releasable(g, row.id, row.answer_revision, row.excerpt) ||
            !owner(ctx)
          )
            deny();

          const message =
            decision === "post"
              ? appendMessage(
                  { channelId: input.channelId, body: row.excerpt },
                  user.userId,
                  g.assignment,
                )
              : null;

          if (
            !db
              .prepare(
                `UPDATE team_bot_replies SET state=?,message_id=?,decided_by=?,decided_at=? WHERE review_id=? AND state='pending'`,
              )
              .run(
                state,
                message?.value.id ?? null,
                user.userId,
                Date.now(),
                row.review_id,
              ).changes
          )
            deny();

          return message;
        })
        .immediate();

      posted?.publish();
      invalidate([g.memberId, g.issuedBy]);

      return ok;
    },
  };
}
