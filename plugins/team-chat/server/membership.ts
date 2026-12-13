import { randomUUID } from "node:crypto";
import type {
  TeamBotRoom,
  TeamBotRuntime,
  PluginApi,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { prepareCached } from "./stmt-cache";

export function clearMemberAccess(
  db: Database.Database,
  userId: string,
  grantedBefore?: number,
): void {
  const cutoff = grantedBefore ?? null;

  const channelIds = JSON.stringify(
    prepareCached<
      [string, number | null, number | null],
      { channel_id: string }
    >(
      db,
      "SELECT channel_id FROM channel_members WHERE user_id = ? AND (? IS NULL OR joined_at <= ?)",
    )
      .all(userId, cutoff, cutoff)
      .map((row) => row.channel_id),
  );

  prepareCached(
    db,
    `UPDATE channels SET dm_key = NULL
     WHERE kind = 'dm' AND id IN
       (SELECT value FROM json_each(?))`,
  ).run(channelIds);
  prepareCached(
    db,
    `DELETE FROM channel_members WHERE user_id = ?
    AND channel_id IN (SELECT value FROM json_each(?))`,
  ).run(userId, channelIds);
  prepareCached(
    db,
    "DELETE FROM user_group_members WHERE user_id = ? AND (? IS NULL OR added_at <= ?)",
  ).run(userId, cutoff, cutoff);
  prepareCached(
    db,
    `DELETE FROM thread_reads WHERE user_id = ? AND (? IS NULL OR root_message_id IN
    (SELECT id FROM messages WHERE channel_id IN (SELECT value FROM json_each(?))))`,
  ).run(userId, cutoff, channelIds);
  prepareCached(
    db,
    `DELETE FROM message_read_marks WHERE user_id = ? AND (? IS NULL OR message_id IN
    (SELECT id FROM messages WHERE channel_id IN (SELECT value FROM json_each(?))))`,
  ).run(userId, cutoff, channelIds);
  prepareCached(
    db,
    `UPDATE attachments SET status = 'deleted' WHERE uploader_user_id = ? AND status IN ('uploading', 'staged')
      AND (? IS NULL OR created_at <= ? OR channel_id IN (SELECT value FROM json_each(?)))`,
  ).run(userId, cutoff, cutoff, channelIds);
}

export function lunaRoomIdentity(
  api: PluginApi,
  db: Database.Database,
  input: { projectId: string; channelId: string },
  context: ExperimentalPluginRpcHandlerContext,
) {
  const { projectId, channelId } = input;
  const caller = context.experimental_callerUser;
  const human = context.experimental_humanActionContext;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    caller?.role !== "owner" ||
    !human?.ownerInteractive ||
    !human.sessionId ||
    !(human.expiresAt > Date.now()) ||
    context.experimental_signal.aborted
  )
    throw new Error("Verify your owner session to read this room.");

  const member = currentTeamMembers(api)?.find(
    (person) => person.userId === caller.userId && person.role === "owner",
  );

  if (!member) throw new Error("Room unavailable");

  return db.transaction(() => {
    const room = db
      .prepare<
        [string, string, string, number],
        { joinedAt: number; revision: number }
      >(
        `SELECT m.joined_at AS joinedAt,c.updated_at AS revision FROM channels c
       JOIN channel_members m ON c.id=m.channel_id
       JOIN team_profiles p ON p.user_id=m.user_id
       WHERE c.id=? AND c.project_id=? AND c.kind IN ('public','private')
       AND c.archived_at IS NULL AND p.revoked_at IS NULL AND p.source='omnyo'
       AND p.user_id=? AND p.membership_generation=?`,
      )
      .get(channelId, projectId, caller.userId, member.membershipGeneration);

    const active = roomMembership(db, api.experimental_team?.bots).current(
      channelId,
      caller.userId,
    );

    if (!room || !active) throw new Error("Room unavailable");

    return {
      ...room,
      generation: member.membershipGeneration,
      identity: JSON.stringify([
        projectId,
        channelId,
        room.joinedAt,
        member.membershipGeneration,
        active.generation,
        active.epoch,
      ]),
    };
  })();
}

export function readLunaRoom(
  api: PluginApi,
  db: Database.Database,
  input: { projectId: string; channelId: string },
  context: ExperimentalPluginRpcHandlerContext,
  expected?: string,
) {
  const { channelId, projectId } = input;

  return db.transaction(() => {
    const { identity, ...room } = lunaRoomIdentity(api, db, input, context);

    if (expected !== undefined && expected !== identity)
      throw new Error("Room membership changed.");

    const messages = db
      .prepare<[string], { id: string; body: string; observedAt: number }>(
        `SELECT id,body,COALESCE(edited_at,created_at) AS observedAt FROM messages
       WHERE channel_id=? AND deleted_at IS NULL AND parent_message_id IS NULL ORDER BY seq DESC LIMIT 20`,
      )
      .all(channelId);

    const references = messages
      .flatMap(({ id, body, observedAt }) =>
        Array.from(
          body.matchAll(/(?:^|\s)@thread:(thr_[\w-]{1,120})(?=$|\s|[.,!?#])/gu),
          (match) => ({ messageId: id, threadId: match[1]!, observedAt }),
        ),
      )
      .slice(0, 20);

    return { channelId, projectId, ...room, references };
  })();
}

export function currentTeamMembers(api: PluginApi) {
  return api.experimental_team?.listMembers().map((member) => {
    const generation = member.membershipGeneration;

    if (
      generation === undefined ||
      !Number.isSafeInteger(generation) ||
      generation < 0
    )
      throw new Error("Team Chat needs current team membership information");

    return { ...member, membershipGeneration: generation };
  });
}

/** Runs at both RPC and media boundaries; membership may change before bootstrap. */
export function reconcileMembershipAccess(
  db: Database.Database,
  members: ReturnType<typeof currentTeamMembers>,
): void {
  if (!members || members.length === 0) return;

  const currentMembers = new Map(
    members.map((member) => [member.userId, member]),
  );

  const profiles = prepareCached<
    [],
    {
      user_id: string;
      membership_generation: number | null;
      revoked_at: number | null;
    }
  >(
    db,
    `SELECT user_id, membership_generation, revoked_at
    FROM team_profiles WHERE source = 'omnyo'`,
  ).all();

  const now = Date.now();
  db.transaction(() => {
    for (const profile of profiles) {
      if (profile.user_id === "local-owner") continue;
      const member = currentMembers.get(profile.user_id);

      if (!member) {
        if (profile.revoked_at === null) {
          clearMemberAccess(db, profile.user_id);
          prepareCached(
            db,
            "UPDATE team_profiles SET revoked_at = ?, updated_at = ? WHERE user_id = ?",
          ).run(now, now, profile.user_id);
        }

        continue;
      }

      if (
        profile.revoked_at !== null ||
        (profile.membership_generation !== null &&
          profile.membership_generation !== member.membershipGeneration)
      )
        clearMemberAccess(db, profile.user_id);
      else if (profile.membership_generation === null)
        clearMemberAccess(db, profile.user_id, member.membershipGeneration);

      if (
        profile.membership_generation !== member.membershipGeneration ||
        profile.revoked_at !== null
      ) {
        prepareCached(
          db,
          `UPDATE team_profiles
          SET membership_generation = ?, revoked_at = NULL, updated_at = ? WHERE user_id = ?`,
        ).run(member.membershipGeneration, now, profile.user_id);
      }
    }
  })();
}

type Withdrawal = {
  id: string;
  channel_id: string;
  generation: number;
  member_id: string | null;
  epoch: string | null;
  requested_at: number;
  phase: "prepared" | "detached";
};

export function roomMembership(
  db: Database.Database,
  runtime: TeamBotRuntime | undefined,
) {
  function current(channelId: string, memberId: string): TeamBotRoom | null {
    return (
      prepareCached<[string, string], TeamBotRoom>(
        db,
        `SELECT c.id AS channelId,c.bot_generation AS generation,m.bot_epoch AS epoch
      FROM channels c JOIN channel_members m ON c.id=m.channel_id
      WHERE c.id=? AND m.user_id=? AND c.archived_at IS NULL AND c.kind!='dm' AND m.bot_epoch IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM team_bot_withdrawals w WHERE w.channel_id=c.id AND w.phase='prepared'
        AND (w.member_id IS NULL OR w.member_id=m.user_id))`,
      ).get(channelId, memberId) ?? null
    );
  }

  function finish(row: Withdrawal) {
    const {
      id,
      channel_id: channelId,
      generation,
      member_id: memberId,
      requested_at: now,
    } = row;

    const fenced = runtime?.fence(
      id,
      memberId === null
        ? { kind: "archive", channelId, generation }
        : {
            kind: "leave",
            memberId,
            room: { channelId, generation, epoch: row.epoch! },
          },
    );

    db.transaction(() => {
      const claimed = db
        .prepare(
          "UPDATE team_bot_withdrawals SET phase=? WHERE id=? AND phase=?",
        )
        .run(runtime && fenced !== false ? "done" : "detached", id, row.phase);

      if (!claimed.changes || row.phase !== "prepared") return;

      if (memberId === null) {
        db.prepare(`UPDATE channels SET archived_at=?,updated_at=?,bot_generation=bot_generation+1
          WHERE id=? AND bot_generation=? AND archived_at IS NULL`).run(
          now,
          now,
          channelId,
          generation,
        );
      } else {
        db.prepare(
          "DELETE FROM channel_members WHERE channel_id=? AND user_id=? AND bot_epoch=?",
        ).run(channelId, memberId, row.epoch);
      }
    }).immediate();
  }

  function recover() {
    const pending = db
      .prepare<[], Withdrawal>(
        runtime
          ? "SELECT * FROM team_bot_withdrawals WHERE phase!='done' ORDER BY rowid"
          : "SELECT * FROM team_bot_withdrawals WHERE phase='prepared' ORDER BY rowid",
      )
      .all();

    for (const row of pending) finish(row);
  }

  function withdraw(
    channelId: string,
    actor: string,
    kind: "leave" | "archive",
    now: number,
  ) {
    recover();

    const row = db
      .transaction((): Withdrawal | null => {
        const room =
          kind === "archive"
            ? current(channelId, actor)
            : db
                .prepare<[string, string], TeamBotRoom>(
                  `SELECT c.id AS channelId,c.bot_generation AS generation,m.bot_epoch AS epoch
          FROM channels c JOIN channel_members m ON c.id=m.channel_id
          WHERE c.id=? AND m.user_id=? AND m.bot_epoch IS NOT NULL`,
                )
                .get(channelId, actor);

        if (!room) return null;

        const change: Withdrawal = {
          id: randomUUID(),
          channel_id: channelId,
          generation: room.generation,
          member_id: kind === "leave" ? actor : null,
          epoch: kind === "leave" ? room.epoch : null,
          requested_at: now,
          phase: "prepared",
        };

        db.prepare(
          `INSERT INTO team_bot_withdrawals VALUES (@id,@channel_id,@generation,@member_id,@epoch,@requested_at,@phase)`,
        ).run(change);

        return change;
      })
      .immediate();

    if (row) finish(row);
  }

  return { current, withdraw, recover };
}
