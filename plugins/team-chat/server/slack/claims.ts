import type Database from "better-sqlite3";
import type { SlackIdentitySummary } from "../../contract";

interface IdentityRow {
  slack_team_id: string;
  slack_user_id: string;
  team_chat_user_id: string;
  slack_username: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  is_bot: number;
  is_deleted: number;
  is_external: number;
  invite_id: string | null;
  expected_github_login: string | null;
  claim_state: "unclaimed" | "public_only" | "verified";
  claimed_user_id: string | null;
  channel_count: number;
  private_channel_count: number;
  dm_count: number;
}

export function mapIdentityRow(row: IdentityRow): SlackIdentitySummary {
  return {
    slackTeamId: row.slack_team_id,
    slackUserId: row.slack_user_id,
    teamChatUserId: row.team_chat_user_id,
    slackUsername: row.slack_username,
    displayName: row.display_name,
    email: row.email,
    avatarUrl: row.avatar_url,
    isBot: row.is_bot === 1,
    isDeleted: row.is_deleted === 1,
    isExternal: row.is_external === 1,
    inviteId: row.invite_id,
    expectedGithubLogin: row.expected_github_login,
    claimState: row.claim_state,
    claimedUserId: row.claimed_user_id,
    channelCount: row.channel_count,
    privateChannelCount: row.private_channel_count,
    dmCount: row.dm_count,
  };
}

export function listSlackIdentities(
  db: Database.Database,
  slackTeamId?: string | null,
): SlackIdentitySummary[] {
  const rows = slackTeamId
    ? db
        .prepare<[string], IdentityRow>(
          `SELECT * FROM slack_identity_map
           WHERE slack_team_id = ?
           ORDER BY is_bot ASC, is_deleted ASC, is_external ASC, channel_count DESC, LOWER(display_name) ASC`,
        )
        .all(slackTeamId)
    : db
        .prepare<[], IdentityRow>(
          `SELECT * FROM slack_identity_map
           ORDER BY is_bot ASC, is_deleted ASC, is_external ASC, channel_count DESC, LOWER(display_name) ASC`,
        )
        .all();

  return rows.map(mapIdentityRow);
}

export function recordSlackInvites(
  db: Database.Database,
  invites: readonly {
    slackTeamId: string;
    slackUserId: string;
    inviteId: string;
    expectedGithubLogin?: string | null;
  }[],
): void {
  const now = Date.now();

  const stmt = db.prepare(
    `UPDATE slack_identity_map
     SET invite_id = ?, expected_github_login = ?, updated_at = ?
     WHERE slack_team_id = ? AND slack_user_id = ?`,
  );

  const tx = db.transaction(() => {
    for (const item of invites) {
      stmt.run(
        item.inviteId,
        item.expectedGithubLogin?.trim() || null,
        now,
        item.slackTeamId,
        item.slackUserId,
      );
    }
  });

  tx.immediate();
}

function placeholderStillReferenced(
  db: Database.Database,
  placeholderUserId: string,
): boolean {
  const checks = [
    `SELECT 1 FROM channel_members WHERE user_id = ? LIMIT 1`,
    `SELECT 1 FROM messages WHERE author_user_id = ? LIMIT 1`,
    `SELECT 1 FROM attachments WHERE uploader_user_id = ? LIMIT 1`,
    `SELECT 1 FROM channels WHERE created_by = ? LIMIT 1`,
    `SELECT 1 FROM message_reactions WHERE user_id = ? LIMIT 1`,
    `SELECT 1 FROM message_mentions WHERE target_kind = 'user' AND target_id = ? LIMIT 1`,
    `SELECT 1 FROM thread_reads WHERE user_id = ? LIMIT 1`,
    `SELECT 1 FROM channel_pins WHERE pinned_by = ? LIMIT 1`,
    `SELECT 1 FROM channel_bookmarks WHERE created_by = ? LIMIT 1`,
    `SELECT 1 FROM user_groups WHERE created_by = ? LIMIT 1`,
    `SELECT 1 FROM user_group_members WHERE user_id = ? LIMIT 1`,
    `SELECT 1 FROM custom_emojis WHERE created_by = ? LIMIT 1`,
  ];

  for (const sql of checks) {
    if (
      db.prepare<[string], unknown>(sql).get(placeholderUserId) !== undefined
    ) {
      return true;
    }
  }

  return false;
}

export function claimIdentityVerified(
  db: Database.Database,
  args: {
    slackTeamId: string;
    slackUserId: string;
    targetUserId: string;
  },
): SlackIdentitySummary {
  const target = db
    .prepare<
      [string],
      { user_id: string; revoked_at: number | null; source: string }
    >(
      `SELECT user_id, revoked_at, source FROM team_profiles WHERE user_id = ? LIMIT 1`,
    )
    .get(args.targetUserId);

  if (!target || target.source !== "omnyo" || target.revoked_at !== null) {
    throw new Error(
      "Target teammate must be an active Omnyo team member or workspace owner",
    );
  }

  let updatedIdentity!: IdentityRow;

  const tx = db.transaction(() => {
    const identity = db
      .prepare<[string, string], IdentityRow>(
        `SELECT * FROM slack_identity_map
         WHERE slack_team_id = ? AND slack_user_id = ? LIMIT 1`,
      )
      .get(args.slackTeamId, args.slackUserId);

    if (!identity) {
      throw new Error("Slack identity not found");
    }

    if (
      identity.claim_state === "verified" &&
      identity.claimed_user_id === args.targetUserId
    ) {
      updatedIdentity = identity;

      return;
    }

    if (
      identity.claim_state === "verified" &&
      identity.claimed_user_id &&
      identity.claimed_user_id !== args.targetUserId
    ) {
      throw new Error(
        `Slack user @${identity.slack_username} is already verified for another Omnyo teammate`,
      );
    }

    const fromUserId = identity.team_chat_user_id;
    const toUserId = args.targetUserId;
    const now = Date.now();

    if (fromUserId !== toUserId) {
      const eligibleChannels = db
        .prepare<[string], { channel_id: string }>(
          `SELECT channel_id FROM slack_channel_map WHERE slack_team_id = ?`,
        )
        .all(args.slackTeamId)
        .map((r) => r.channel_id);

      if (eligibleChannels.length > 0) {
        const placeholders = eligibleChannels.map(() => "?").join(",");

        db.prepare(
          `INSERT INTO channel_members (channel_id, user_id, muted, last_read_seq, joined_at)
           SELECT channel_id, ?, muted, last_read_seq, joined_at
           FROM channel_members
           WHERE user_id = ? AND channel_id IN (${placeholders})
           ON CONFLICT(channel_id, user_id) DO UPDATE SET
             last_read_seq = MAX(channel_members.last_read_seq, excluded.last_read_seq)`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `DELETE FROM channel_members
           WHERE user_id = ? AND channel_id IN (${placeholders})`,
        ).run(fromUserId, ...eligibleChannels);

        db.prepare(
          `INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at)
           SELECT mr.message_id, ?, mr.emoji, mr.created_at
           FROM message_reactions mr
           JOIN messages m ON m.id = mr.message_id
           WHERE mr.user_id = ? AND m.channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `DELETE FROM message_reactions
           WHERE user_id = ?
             AND message_id IN (SELECT id FROM messages WHERE channel_id IN (${placeholders}))`,
        ).run(fromUserId, ...eligibleChannels);

        db.prepare(
          `INSERT OR IGNORE INTO message_mentions (message_id, target_kind, target_id)
           SELECT mm.message_id, 'user', ?
           FROM message_mentions mm
           JOIN messages m ON m.id = mm.message_id
           WHERE mm.target_kind = 'user' AND mm.target_id = ? AND m.channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `DELETE FROM message_mentions
           WHERE target_kind = 'user' AND target_id = ?
             AND message_id IN (SELECT id FROM messages WHERE channel_id IN (${placeholders}))`,
        ).run(fromUserId, ...eligibleChannels);

        db.prepare(
          `INSERT INTO thread_reads (user_id, root_message_id, last_read_seq, updated_at)
           SELECT ?, tr.root_message_id, tr.last_read_seq, tr.updated_at
           FROM thread_reads tr
           JOIN messages m ON m.id = tr.root_message_id
           WHERE tr.user_id = ? AND m.channel_id IN (${placeholders})
           ON CONFLICT(user_id, root_message_id) DO UPDATE SET
             last_read_seq = MAX(thread_reads.last_read_seq, excluded.last_read_seq),
             updated_at = MAX(thread_reads.updated_at, excluded.updated_at)`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `DELETE FROM thread_reads
           WHERE user_id = ?
             AND root_message_id IN (SELECT id FROM messages WHERE channel_id IN (${placeholders}))`,
        ).run(fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE messages SET author_user_id = ?
           WHERE author_user_id = ? AND channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE attachments SET uploader_user_id = ?
           WHERE uploader_user_id = ? AND channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE channels SET created_by = ?
           WHERE created_by = ? AND id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE channel_pins SET pinned_by = ?
           WHERE pinned_by = ? AND channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE channel_bookmarks SET created_by = ?
           WHERE created_by = ? AND channel_id IN (${placeholders})`,
        ).run(toUserId, fromUserId, ...eligibleChannels);

        db.prepare(
          `UPDATE user_groups SET created_by = ? WHERE created_by = ?`,
        ).run(toUserId, fromUserId);

        db.prepare(
          `INSERT OR IGNORE INTO user_group_members (group_id, user_id, added_at)
           SELECT group_id, ?, added_at FROM user_group_members WHERE user_id = ?`,
        ).run(toUserId, fromUserId);

        db.prepare(`DELETE FROM user_group_members WHERE user_id = ?`).run(
          fromUserId,
        );

        db.prepare(
          `UPDATE custom_emojis SET created_by = ? WHERE created_by = ?`,
        ).run(toUserId, fromUserId);

        const dmChannels = db
          .prepare<string[], { id: string; is_group_dm: number }>(
            `SELECT c.id, c.is_group_dm FROM channels c
             JOIN channel_members cm ON cm.channel_id = c.id
             WHERE c.kind = 'dm' AND c.id IN (${placeholders}) AND cm.user_id = ?`,
          )
          .all(...eligibleChannels, toUserId);

        for (const dm of dmChannels) {
          const members = db
            .prepare<[string], { user_id: string }>(
              `SELECT user_id FROM channel_members WHERE channel_id = ? ORDER BY user_id ASC`,
            )
            .all(dm.id)
            .map((m) => m.user_id);

          if (members.length === 0) continue;

          const canonicalKey =
            dm.is_group_dm === 1
              ? `gdm::${[...new Set(members)].sort().join("::")}`
              : [members[0]!, members[1] ?? members[0]!].sort().join("::");

          const other = db
            .prepare<[string, string], { id: string }>(
              `SELECT id FROM channels WHERE dm_key = ? AND id != ? LIMIT 1`,
            )
            .get(canonicalKey, dm.id);

          if (!other) {
            db.prepare(`UPDATE channels SET dm_key = ? WHERE id = ?`).run(
              canonicalKey,
              dm.id,
            );
          } else {
            const otherMsgCount = db
              .prepare<[string], { cnt: number }>(
                `SELECT COUNT(*) AS cnt FROM messages WHERE channel_id = ?`,
              )
              .get(other.id);

            if ((otherMsgCount?.cnt ?? 0) === 0) {
              db.prepare(`DELETE FROM channels WHERE id = ?`).run(other.id);
              db.prepare(`UPDATE channels SET dm_key = ? WHERE id = ?`).run(
                canonicalKey,
                dm.id,
              );
            } else {
              db.prepare(`UPDATE channels SET dm_key = ? WHERE id = ?`).run(
                `slack-dm:${dm.id}`,
                dm.id,
              );
            }
          }
        }
      }
    }

    if (fromUserId !== toUserId) {
      const placeholderProfile = db
        .prepare<
          [string],
          {
            title: string | null;
            status_text: string | null;
            status_emoji: string | null;
            timezone: string | null;
          }
        >(
          `SELECT title, status_text, status_emoji, timezone FROM team_profiles WHERE user_id = ? LIMIT 1`,
        )
        .get(fromUserId);

      if (placeholderProfile) {
        db.prepare(
          `UPDATE team_profiles
           SET title = COALESCE(title, ?),
               status_text = COALESCE(status_text, ?),
               status_emoji = COALESCE(status_emoji, ?),
               timezone = COALESCE(timezone, ?)
           WHERE user_id = ?`,
        ).run(
          placeholderProfile.title,
          placeholderProfile.status_text,
          placeholderProfile.status_emoji,
          placeholderProfile.timezone,
          toUserId,
        );
      }
    }

    db.prepare(
      `UPDATE slack_identity_map
       SET claim_state = 'verified', claimed_user_id = ?, updated_at = ?
       WHERE slack_team_id = ? AND slack_user_id = ?`,
    ).run(toUserId, now, args.slackTeamId, args.slackUserId);

    if (
      fromUserId !== toUserId &&
      !placeholderStillReferenced(db, fromUserId)
    ) {
      db.prepare(
        `DELETE FROM team_profiles WHERE user_id = ? AND source != 'omnyo'`,
      ).run(fromUserId);
    }

    updatedIdentity = db
      .prepare<[string, string], IdentityRow>(
        `SELECT * FROM slack_identity_map
         WHERE slack_team_id = ? AND slack_user_id = ? LIMIT 1`,
      )
      .get(args.slackTeamId, args.slackUserId)!;
  });

  tx.immediate();

  return mapIdentityRow(updatedIdentity);
}

export function reconcileAcceptedSlackInvites(
  db: Database.Database,
  acceptances: readonly {
    inviteId: string;
    expectedGithubLogin: string | null;
    acceptedByUserId: string;
    acceptedByGithubLogin: string | null;
    revokedAt: number | null;
  }[],
): number {
  let reconciledCount = 0;
  const now = Date.now();

  for (const acc of acceptances) {
    if (acc.revokedAt !== null) {
      continue;
    }

    const matchingRows = db
      .prepare<[string], IdentityRow>(
        `SELECT * FROM slack_identity_map WHERE invite_id = ?`,
      )
      .all(acc.inviteId);

    for (const row of matchingRows) {
      if (row.claim_state === "verified") {
        continue;
      }

      const expected = (row.expected_github_login ?? acc.expectedGithubLogin)
        ?.trim()
        .toLowerCase();

      const actual = acc.acceptedByGithubLogin?.trim().toLowerCase();

      if (expected && actual && expected === actual) {
        const activeTarget = db
          .prepare<[string], { ok: number }>(
            `SELECT 1 AS ok FROM team_profiles WHERE user_id = ? AND source = 'omnyo' AND revoked_at IS NULL LIMIT 1`,
          )
          .get(acc.acceptedByUserId);

        if (activeTarget) {
          claimIdentityVerified(db, {
            slackTeamId: row.slack_team_id,
            slackUserId: row.slack_user_id,
            targetUserId: acc.acceptedByUserId,
          });
          reconciledCount += 1;
        }
      } else {
        const res = db
          .prepare(
            `UPDATE slack_identity_map
             SET claim_state = 'public_only', claimed_user_id = ?, updated_at = ?
             WHERE slack_team_id = ? AND slack_user_id = ? AND claim_state = 'unclaimed'`,
          )
          .run(acc.acceptedByUserId, now, row.slack_team_id, row.slack_user_id);

        if (res.changes > 0) {
          reconciledCount += 1;
        }
      }
    }
  }

  return reconciledCount;
}
