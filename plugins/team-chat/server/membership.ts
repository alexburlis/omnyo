import type { PluginApi } from "@omnyo/plugin-sdk";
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
