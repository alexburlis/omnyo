import type { TeamChatRole } from "../../contract-shared";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import type Database from "better-sqlite3";
import { GENERAL_CHANNEL_ID } from "../../contract";
import { pathInside, sanitizeFileName } from "../attachments";
import { unicodeToSlackEmojiName } from "./emoji-map";
import { createPrefixedId } from "./helpers";
import { resolveCachedAvatarFile } from "./media";
import { convertMarkdownToSlackMrkdwn } from "./mrkdwn";

interface ZipOutputEntry {
  name: string;
  compressed: Buffer;
  uncompressedSize: number;
  crc: number;
  offset: number;
}

async function writeBoundedZipFile(
  destPath: string,
  entries: ReadonlyArray<{ name: string; content: Buffer | string }>,
): Promise<number> {
  await mkdir(dirname(destPath), { recursive: true });
  const handle = await open(destPath, "w");

  try {
    const writtenEntries: ZipOutputEntry[] = [];
    let offset = 0;

    for (const entry of entries) {
      const raw =
        typeof entry.content === "string"
          ? Buffer.from(entry.content, "utf8")
          : entry.content;

      const compressed = deflateRawSync(raw);
      const checksum = crc32(raw) >>> 0;
      const nameBuf = Buffer.from(entry.name, "utf8");
      const useZip64Lfh = raw.length >= 0xffffffff || compressed.length >= 0xffffffff;

      const zip64Extra = useZip64Lfh ? Buffer.alloc(20) : Buffer.alloc(0);

      if (useZip64Lfh) {
        zip64Extra.writeUInt16LE(0x0001, 0);
        zip64Extra.writeUInt16LE(16, 2);
        zip64Extra.writeBigUInt64LE(BigInt(raw.length), 4);
        zip64Extra.writeBigUInt64LE(BigInt(compressed.length), 12);
      }

      const lfh = Buffer.alloc(30);
      lfh.writeUInt32LE(0x04034b50, 0);
      lfh.writeUInt16LE(useZip64Lfh ? 45 : 20, 4);
      lfh.writeUInt16LE(0x800, 6);
      lfh.writeUInt16LE(8, 8);
      lfh.writeUInt32LE(checksum, 14);
      lfh.writeUInt32LE(
        useZip64Lfh ? 0xffffffff : compressed.length,
        18,
      );
      lfh.writeUInt32LE(useZip64Lfh ? 0xffffffff : raw.length, 22);
      lfh.writeUInt16LE(nameBuf.length, 26);
      lfh.writeUInt16LE(zip64Extra.length, 28);

      const headerBuf = Buffer.concat([lfh, nameBuf, zip64Extra]);
      await handle.write(headerBuf, 0, headerBuf.length, offset);
      offset += headerBuf.length;

      if (compressed.length > 0) {
        await handle.write(compressed, 0, compressed.length, offset);
        offset += compressed.length;
      }

      writtenEntries.push({
        name: entry.name,
        compressed,
        uncompressedSize: raw.length,
        crc: checksum,
        offset: offset - headerBuf.length - compressed.length,
      });
    }

    const cdOffset = offset;
    const cdParts: Buffer[] = [];

    for (const item of writtenEntries) {
      const nameBuf = Buffer.from(item.name, "utf8");
      const needUncomp64 = item.uncompressedSize >= 0xffffffff;
      const needComp64 = item.compressed.length >= 0xffffffff;
      const needOffset64 = item.offset >= 0xffffffff;

      const extraPayloadLen =
        (needUncomp64 ? 8 : 0) + (needComp64 ? 8 : 0) + (needOffset64 ? 8 : 0);

      const extraBuf =
        extraPayloadLen > 0 ? Buffer.alloc(4 + extraPayloadLen) : Buffer.alloc(0);

      if (extraPayloadLen > 0) {
        extraBuf.writeUInt16LE(0x0001, 0);
        extraBuf.writeUInt16LE(extraPayloadLen, 2);
        let p = 4;

        if (needUncomp64) {
          extraBuf.writeBigUInt64LE(BigInt(item.uncompressedSize), p);
          p += 8;
        }

        if (needComp64) {
          extraBuf.writeBigUInt64LE(BigInt(item.compressed.length), p);
          p += 8;
        }

        if (needOffset64) {
          extraBuf.writeBigUInt64LE(BigInt(item.offset), p);
        }
      }

      const cdh = Buffer.alloc(46);
      cdh.writeUInt32LE(0x02014b50, 0);
      cdh.writeUInt16LE(0x031e, 4);
      cdh.writeUInt16LE(extraPayloadLen > 0 ? 45 : 20, 6);
      cdh.writeUInt16LE(0x800, 8);
      cdh.writeUInt16LE(8, 10);
      cdh.writeUInt32LE(item.crc, 16);
      cdh.writeUInt32LE(
        needComp64 ? 0xffffffff : item.compressed.length,
        20,
      );
      cdh.writeUInt32LE(
        needUncomp64 ? 0xffffffff : item.uncompressedSize,
        24,
      );
      cdh.writeUInt16LE(nameBuf.length, 28);
      cdh.writeUInt16LE(extraBuf.length, 30);
      cdh.writeUInt32LE(needOffset64 ? 0xffffffff : item.offset, 42);

      cdParts.push(cdh, nameBuf, extraBuf);
    }

    const cdBuf = Buffer.concat(cdParts);
    await handle.write(cdBuf, 0, cdBuf.length, offset);
    offset += cdBuf.length;

    const needsZip64Eocd =
      writtenEntries.length >= 0xffff ||
      cdBuf.length >= 0xffffffff ||
      cdOffset >= 0xffffffff;

    if (needsZip64Eocd) {
      const zip64EocdOffset = offset;
      const zip64Eocd = Buffer.alloc(56);
      zip64Eocd.writeUInt32LE(0x06064b50, 0);
      zip64Eocd.writeBigUInt64LE(44n, 4);
      zip64Eocd.writeUInt16LE(45, 12);
      zip64Eocd.writeUInt16LE(45, 14);
      zip64Eocd.writeBigUInt64LE(BigInt(writtenEntries.length), 24);
      zip64Eocd.writeBigUInt64LE(BigInt(writtenEntries.length), 32);
      zip64Eocd.writeBigUInt64LE(BigInt(cdBuf.length), 40);
      zip64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);

      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
      locator.writeUInt32LE(1, 16);

      await handle.write(zip64Eocd, 0, zip64Eocd.length, offset);
      offset += zip64Eocd.length;
      await handle.write(locator, 0, locator.length, offset);
      offset += locator.length;
    }

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(
      needsZip64Eocd ? 0xffff : writtenEntries.length,
      8,
    );
    eocd.writeUInt16LE(
      needsZip64Eocd ? 0xffff : writtenEntries.length,
      10,
    );
    eocd.writeUInt32LE(
      needsZip64Eocd ? 0xffffffff : cdBuf.length,
      12,
    );
    eocd.writeUInt32LE(needsZip64Eocd ? 0xffffffff : cdOffset, 16);

    await handle.write(eocd, 0, eocd.length, offset);
    offset += eocd.length;

    return offset;
  } finally {
    await handle.close();
  }
}

interface ExportProfileRow {
  user_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  role: TeamChatRole;
  revoked_at: number | null;
  source: string;
  title: string | null;
  status_text: string | null;
  status_emoji: string | null;
  timezone: string | null;
}

interface ExportChannelRow {
  id: string;
  kind: "public" | "private" | "dm";
  slug: string | null;
  name: string | null;
  topic: string | null;
  description: string | null;
  dm_key: string | null;
  is_group_dm: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

interface ExportMessageRow {
  id: string;
  channel_id: string;
  seq: number;
  parent_message_id: string | null;
  broadcast_to_channel: number;
  author_user_id: string;
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
}

interface ExportAttachmentRow {
  id: string;
  message_id: string | null;
  file_name: string;
  mime: string;
  size_bytes: number;
  blob_path: string;
  created_at: number;
}

export async function exportWorkspaceToSlackZip(args: {
  db: Database.Database;
  dataDir: string;
  ownerUserId: string;
  includeArchived?: boolean;
  includePrivateAndDms?: boolean;
  includeFiles?: boolean;
}): Promise<{
  exportId: string;
  fileName: string;
  sizeBytes: number;
  downloadUrl: string;
  stats: {
    users: number;
    publicChannels: number;
    privateChannels: number;
    mpims: number;
    dms: number;
    messages: number;
    files: number;
    pins: number;
    bookmarks: number;
    userGroups: number;
    customEmojis: number;
  };
}> {
  const { db, dataDir } = args;
  const includeArchived = args.includeArchived ?? true;
  const includePrivateAndDms = args.includePrivateAndDms ?? true;
  const includeFiles = args.includeFiles ?? true;

  const teamRows = db
    .prepare<[], { slack_team_id: string }>(
      `SELECT DISTINCT slack_team_id FROM slack_identity_map`,
    )
    .all();

  const slackTeamId =
    teamRows.length === 1 ? teamRows[0]!.slack_team_id : "T_OMNYO";

  const profiles = db
    .prepare<[], ExportProfileRow>(`SELECT * FROM team_profiles`)
    .all();

  const identityMappings = db
    .prepare<
      [],
      {
        slack_user_id: string;
        team_chat_user_id: string;
        claimed_user_id: string | null;
        claim_state: string;
        email: string | null;
      }
    >(
      `SELECT slack_user_id, team_chat_user_id, claimed_user_id, claim_state, email
       FROM slack_identity_map`,
    )
    .all();

  const slackIdByUserId = new Map<string, string>();
  const emailByUserId = new Map<string, string>();
  const usedSlackIds = new Set<string>();

  for (const row of identityMappings) {
    const effective =
      row.claim_state === "verified" && row.claimed_user_id
        ? row.claimed_user_id
        : row.team_chat_user_id;

    if (!slackIdByUserId.has(effective) && !usedSlackIds.has(row.slack_user_id)) {
      slackIdByUserId.set(effective, row.slack_user_id);
      usedSlackIds.add(row.slack_user_id);
    }

    if (row.email && !emailByUserId.has(effective)) {
      emailByUserId.set(effective, row.email);
    }
  }

  let nextSyntheticUserIdx = 1;

  const getSlackUserId = (userId: string): string => {
    const existing = slackIdByUserId.get(userId);

    if (existing) return existing;

    let candidate: string;

    do {
      candidate = `UOMNYO${String(nextSyntheticUserIdx).padStart(4, "0")}`;
      nextSyntheticUserIdx += 1;
    } while (usedSlackIds.has(candidate));

    usedSlackIds.add(candidate);
    slackIdByUserId.set(userId, candidate);

    return candidate;
  };

  const zipEntries: Array<{ name: string; content: Buffer | string }> = [];
  const slackUserIdByHandle = new Map<string, string>();
  const exportedUsers: Record<string, unknown>[] = [];

  for (const prof of profiles) {
    const sid = getSlackUserId(prof.user_id);
    slackUserIdByHandle.set(prof.handle.toLowerCase(), sid);

    let avatarExt: string | null = null;

    if (
      includeFiles &&
      prof.avatar_url &&
      prof.avatar_url.startsWith("/api/v1/plugins/team-chat/http/slack-import/avatar?id=")
    ) {
      const avatarId = decodeURIComponent(
        prof.avatar_url.slice(
          "/api/v1/plugins/team-chat/http/slack-import/avatar?id=".length,
        ),
      );

      const resolved = await resolveCachedAvatarFile(dataDir, avatarId);

      if (resolved) {
        avatarExt = extname(resolved.fullPath).slice(1) || "png";
        const avatarBytes = await readFile(resolved.fullPath);
        zipEntries.push({
          name: `__avatars/${sid}.${avatarExt}`,
          content: avatarBytes,
        });
      }
    }

    exportedUsers.push({
      id: sid,
      team_id: slackTeamId,
      name: prof.handle,
      real_name: prof.display_name,
      deleted: prof.revoked_at !== null,
      is_owner: prof.role === "owner",
      is_admin: prof.role === "owner" || prof.role === "admin",
      is_primary_owner: prof.user_id === "local-owner",
      is_bot: prof.source === "slack_bot",
      is_restricted: prof.source === "slack_external",
      is_ultra_restricted: false,
      tz: prof.timezone ?? undefined,
      profile: {
        display_name: prof.display_name,
        real_name: prof.display_name,
        email: emailByUserId.get(prof.user_id) ?? undefined,
        title: prof.title ?? undefined,
        status_text: prof.status_text ?? undefined,
        status_emoji: prof.status_emoji
          ? `:${unicodeToSlackEmojiName(prof.status_emoji)}:`
          : undefined,
        ...(avatarExt
          ? {
              image_192: `https://avatars.slack-edge.com/local/${sid}.${avatarExt}`,
            }
          : prof.avatar_url
            ? { image_192: prof.avatar_url }
            : {}),
      },
    });
  }

  zipEntries.push({
    name: "users.json",
    content: JSON.stringify(exportedUsers, null, 2),
  });

  const userGroupRows = db
    .prepare<
      [],
      {
        id: string;
        handle: string;
        name: string;
        description: string | null;
        created_by: string;
        created_at: number;
      }
    >(`SELECT id, handle, name, description, created_by, created_at FROM user_groups ORDER BY created_at ASC`)
    .all();

  const ugMapRows = db
    .prepare<[], { slack_group_id: string; group_id: string }>(
      `SELECT slack_group_id, group_id FROM slack_usergroup_map`,
    )
    .all();

  const slackGroupIdByGroupId = new Map<string, string>();

  for (const r of ugMapRows) {
    if (!slackGroupIdByGroupId.has(r.group_id)) {
      slackGroupIdByGroupId.set(r.group_id, r.slack_group_id);
    }
  }

  const slackUserGroupIdByHandle = new Map<string, string>();
  const exportedUserGroups: Record<string, unknown>[] = [];
  let ugCounter = 1;

  for (const ug of userGroupRows) {
    const sgid =
      slackGroupIdByGroupId.get(ug.id) ??
      `SOMNYO${String(ugCounter++).padStart(4, "0")}`;

    slackUserGroupIdByHandle.set(ug.handle.toLowerCase(), sgid);

    const members = db
      .prepare<[string], { user_id: string }>(
        `SELECT user_id FROM user_group_members WHERE group_id = ?`,
      )
      .all(ug.id)
      .map((m) => getSlackUserId(m.user_id));

    exportedUserGroups.push({
      id: sgid,
      team_id: slackTeamId,
      name: ug.name,
      handle: ug.handle,
      description: ug.description ?? "",
      created_by: getSlackUserId(ug.created_by),
      date_create: Math.floor(ug.created_at / 1000),
      users: members,
    });
  }

  if (exportedUserGroups.length > 0) {
    zipEntries.push({
      name: "usergroups.json",
      content: JSON.stringify(exportedUserGroups, null, 2),
    });
  }

  const customEmojiRows = db
    .prepare<[], { name: string; blob_path: string; mime: string }>(
      `SELECT name, blob_path, mime FROM custom_emojis ORDER BY name ASC`,
    )
    .all();

  const emojiJson: Record<string, string> = {};

  for (const em of customEmojiRows) {
    const ext = extname(em.blob_path).slice(1) || "png";

    emojiJson[em.name] =
      `https://emoji.slack-edge.com/${slackTeamId}/${em.name}/local.${ext}`;

    if (includeFiles) {
      try {
        const full = pathInside(dataDir, em.blob_path);
        const bytes = await readFile(full);
        zipEntries.push({
          name: `__emojis/${em.name}.${ext}`,
          content: bytes,
        });
      } catch {}
    }
  }

  if (customEmojiRows.length > 0) {
    zipEntries.push({
      name: "emoji.json",
      content: JSON.stringify(emojiJson, null, 2),
    });
  }

  const channelQuery = includeArchived
    ? `SELECT * FROM channels ORDER BY created_at ASC`
    : `SELECT * FROM channels WHERE archived_at IS NULL ORDER BY created_at ASC`;

  const allChannels = db
    .prepare<[], ExportChannelRow>(channelQuery)
    .all()
    .filter((ch) => includePrivateAndDms || ch.kind === "public");

  const slackChannelMapRows = db
    .prepare<
      [],
      { slack_channel_id: string; channel_id: string; slack_kind: string }
    >(`SELECT slack_channel_id, channel_id, slack_kind FROM slack_channel_map`)
    .all();

  const slackChanIdByChannelId = new Map<string, string>();
  const usedChannelSlackIds = new Set<string>();

  for (const row of slackChannelMapRows) {
    if (
      !slackChanIdByChannelId.has(row.channel_id) &&
      !usedChannelSlackIds.has(row.slack_channel_id)
    ) {
      slackChanIdByChannelId.set(row.channel_id, row.slack_channel_id);
      usedChannelSlackIds.add(row.slack_channel_id);
    }
  }

  let nextChanSeq = 1;

  const getSlackChannelId = (ch: ExportChannelRow): string => {
    const existing = slackChanIdByChannelId.get(ch.id);

    if (existing) return existing;

    const prefix =
      ch.kind === "dm" && ch.is_group_dm === 0
        ? "D"
        : ch.kind === "public"
          ? "C"
          : "G";

    let candidate: string;

    do {
      candidate = `${prefix}OMNYO${String(nextChanSeq).padStart(4, "0")}`;
      nextChanSeq += 1;
    } while (usedChannelSlackIds.has(candidate));

    usedChannelSlackIds.add(candidate);
    slackChanIdByChannelId.set(ch.id, candidate);

    return candidate;
  };

  const slackChannelIdBySlug = new Map<string, string>();
  const folderNameByChannelId = new Map<string, string>();
  const usedFolders = new Set<string>();

  for (const ch of allChannels) {
    const scid = getSlackChannelId(ch);

    if (ch.kind !== "dm") {
      const slug = (ch.slug ?? ch.name ?? scid).toLowerCase();
      slackChannelIdBySlug.set(slug, scid);
    }

    const baseFolder =
      ch.kind === "dm"
        ? scid
        : (ch.slug ?? ch.name ?? scid).replace(/[\\/\0]/gu, "_");

    let folder = baseFolder;

    if (usedFolders.has(folder)) {
      folder = `${baseFolder}-${scid}`;
    }

    usedFolders.add(folder);
    folderNameByChannelId.set(ch.id, folder);
  }

  const publicExport: Record<string, unknown>[] = [];
  const privateExport: Record<string, unknown>[] = [];
  const mpimExport: Record<string, unknown>[] = [];
  const dmExport: Record<string, unknown>[] = [];

  let totalMessages = 0;
  let totalFiles = 0;
  let totalPins = 0;
  let totalBookmarks = 0;

  for (const ch of allChannels) {
    const scid = getSlackChannelId(ch);
    const folder = folderNameByChannelId.get(ch.id)!;

    const memberRows = db
      .prepare<[string], { user_id: string }>(
        `SELECT user_id FROM channel_members WHERE channel_id = ?`,
      )
      .all(ch.id);

    const slackMembers = memberRows.map((m) => getSlackUserId(m.user_id));

    const msgs = db
      .prepare<[string], ExportMessageRow>(
        `SELECT * FROM messages WHERE channel_id = ? ORDER BY seq ASC`,
      )
      .all(ch.id);

    const tsByMessageId = new Map<string, string>();
    let lastSec = 0;
    let lastMicro = 0;

    for (const msg of msgs) {
      let sec = Math.max(1_357_000_000, Math.floor(msg.created_at / 1000));
      let micro = Math.max(0, (msg.created_at % 1000) * 1000);

      if (sec < lastSec || (sec === lastSec && micro <= lastMicro)) {
        sec = lastSec;
        micro = lastMicro + 1;

        if (micro >= 1_000_000) {
          sec += 1;
          micro = 0;
        }
      }

      lastSec = sec;
      lastMicro = micro;
      tsByMessageId.set(msg.id, `${sec}.${String(micro).padStart(6, "0")}`);
    }

    const pinRows = db
      .prepare<
        [string],
        { message_id: string; pinned_by: string; pinned_at: number }
      >(
        `SELECT message_id, pinned_by, pinned_at FROM channel_pins WHERE channel_id = ? ORDER BY pinned_at ASC`,
      )
      .all(ch.id);

    const pinnedByMsgId = new Set<string>();
    const channelPinsJson: Record<string, unknown>[] = [];

    for (const pin of pinRows) {
      const msgTs = tsByMessageId.get(pin.message_id);

      if (!msgTs) continue;
      pinnedByMsgId.add(pin.message_id);
      totalPins += 1;
      channelPinsJson.push({
        id: msgTs,
        type: "C",
        user: getSlackUserId(pin.pinned_by),
        created: Math.floor(pin.pinned_at / 1000),
      });
    }

    const bookmarkRows = db
      .prepare<
        [string],
        { title: string; url: string; emoji: string | null; kind: string }
      >(
        `SELECT title, url, emoji, kind FROM channel_bookmarks WHERE channel_id = ? ORDER BY sort_order ASC, created_at ASC`,
      )
      .all(ch.id);

    totalBookmarks += bookmarkRows.length;

    const channelBookmarksJson = bookmarkRows.map((bm) => ({
      title: bm.title,
      link: bm.url,
      type: bm.kind,
      ...(bm.emoji ? { emoji: `:${unicodeToSlackEmojiName(bm.emoji)}:` } : {}),
    }));

    const replyStatsByRoot = new Map<
      string,
      { count: number; users: Set<string> }
    >();

    for (const msg of msgs) {
      if (msg.parent_message_id) {
        let entry = replyStatsByRoot.get(msg.parent_message_id);

        if (!entry) {
          entry = { count: 0, users: new Set() };
          replyStatsByRoot.set(msg.parent_message_id, entry);
        }

        entry.count += 1;
        entry.users.add(getSlackUserId(msg.author_user_id));
      }
    }

    const dayBuckets = new Map<string, Record<string, unknown>[]>();

    for (const msg of msgs) {
      totalMessages += 1;
      const ts = tsByMessageId.get(msg.id)!;
      const authorSlackId = getSlackUserId(msg.author_user_id);

      const attRows = db
        .prepare<[string], ExportAttachmentRow>(
          `SELECT id, message_id, file_name, mime, size_bytes, blob_path, created_at
           FROM attachments
           WHERE message_id = ? AND status = 'attached'
           ORDER BY created_at ASC`,
        )
        .all(msg.id);

      const exportedFiles: Record<string, unknown>[] = [];

      for (const att of attRows) {
        const safeName = sanitizeFileName(att.file_name);

        if (includeFiles) {
          try {
            const fullPath = pathInside(dataDir, att.blob_path);
            const fileBytes = await readFile(fullPath);
            zipEntries.push({
              name: `__uploads/${att.id}/${safeName}`,
              content: fileBytes,
            });
            totalFiles += 1;
          } catch {}
        }

        exportedFiles.push({
          id: att.id,
          name: att.file_name,
          title: att.file_name,
          mimetype: att.mime,
          size: att.size_bytes,
          mode: "hosted",
          is_external: false,
          url_private_download: `https://files.slack.com/files-pri/${slackTeamId}-${att.id}/${encodeURIComponent(safeName)}`,
        });
      }

      const reactionRows = db
        .prepare<[string], { user_id: string; emoji: string }>(
          `SELECT user_id, emoji FROM message_reactions WHERE message_id = ? ORDER BY created_at ASC`,
        )
        .all(msg.id);

      const reactionBuckets = new Map<string, string[]>();

      for (const r of reactionRows) {
        const name = unicodeToSlackEmojiName(r.emoji);
        let list = reactionBuckets.get(name);

        if (!list) {
          list = [];
          reactionBuckets.set(name, list);
        }

        list.push(getSlackUserId(r.user_id));
      }

      const reactionsJson = [...reactionBuckets.entries()].map(
        ([name, users]) => ({
          name,
          count: users.length,
          users,
        }),
      );

      const slackText =
        msg.deleted_at !== null
          ? ""
          : convertMarkdownToSlackMrkdwn(msg.body, {
              slackUserIdByHandle,
              slackChannelIdBySlug,
              slackUserGroupIdByHandle,
            });

      const rootStats = replyStatsByRoot.get(msg.id);

      const threadTs = msg.parent_message_id
        ? tsByMessageId.get(msg.parent_message_id)
        : rootStats
          ? ts
          : undefined;

      const msgObj: Record<string, unknown> = {
        type: "message",
        ts,
        user: authorSlackId,
        text: slackText,
      };

      if (msg.deleted_at !== null) {
        msgObj.subtype = "tombstone";
      } else if (msg.parent_message_id && msg.broadcast_to_channel === 1) {
        msgObj.subtype = "thread_broadcast";
      }

      if (threadTs) {
        msgObj.thread_ts = threadTs;
      }

      if (rootStats) {
        msgObj.reply_count = rootStats.count;
        msgObj.reply_users = [...rootStats.users];
      }

      if (msg.edited_at !== null) {
        msgObj.edited = {
          user: authorSlackId,
          ts: `${Math.floor(msg.edited_at / 1000)}.000000`,
        };
      }

      if (reactionsJson.length > 0) {
        msgObj.reactions = reactionsJson;
      }

      if (exportedFiles.length > 0) {
        msgObj.files = exportedFiles;
      }

      if (pinnedByMsgId.has(msg.id)) {
        msgObj.pinned_to = [scid];
      }

      const dayKey = new Date(msg.created_at).toISOString().slice(0, 10);
      let bucket = dayBuckets.get(dayKey);

      if (!bucket) {
        bucket = [];
        dayBuckets.set(dayKey, bucket);
      }

      bucket.push(msgObj);
    }

    for (const [dayKey, items] of [...dayBuckets.entries()].sort((a, b) =>
      a[0].localeCompare(b[0]),
    )) {
      zipEntries.push({
        name: `${folder}/${dayKey}.json`,
        content: JSON.stringify(items, null, 2),
      });
    }

    const baseChannelMeta: Record<string, unknown> = {
      id: scid,
      created: Math.floor(ch.created_at / 1000),
      creator: getSlackUserId(ch.created_by),
      is_archived: ch.archived_at !== null,
      ...(ch.archived_at !== null ? { updated: ch.archived_at } : {}),
      members:
        ch.kind === "dm" && ch.is_group_dm === 0 && slackMembers.length === 1
          ? [slackMembers[0]!, slackMembers[0]!]
          : slackMembers,
      topic: { value: ch.topic ?? "" },
      purpose: { value: ch.description ?? "" },
      ...(channelPinsJson.length > 0 ? { pins: channelPinsJson } : {}),
      ...(channelBookmarksJson.length > 0
        ? { bookmarks: channelBookmarksJson }
        : {}),
    };

    if (ch.kind === "public") {
      publicExport.push({
        ...baseChannelMeta,
        name: ch.slug ?? ch.name ?? scid,
        is_general: ch.id === GENERAL_CHANNEL_ID,
      });
    } else if (ch.kind === "private") {
      privateExport.push({
        ...baseChannelMeta,
        name: ch.slug ?? ch.name ?? scid,
        is_general: false,
      });
    } else if (ch.is_group_dm === 1) {
      mpimExport.push({
        ...baseChannelMeta,
        name: ch.name ?? scid,
      });
    } else {
      dmExport.push(baseChannelMeta);
    }
  }

  zipEntries.push({
    name: "channels.json",
    content: JSON.stringify(publicExport, null, 2),
  });

  if (includePrivateAndDms) {
    zipEntries.push({
      name: "groups.json",
      content: JSON.stringify(privateExport, null, 2),
    });
    zipEntries.push({
      name: "mpims.json",
      content: JSON.stringify(mpimExport, null, 2),
    });
    zipEntries.push({
      name: "dms.json",
      content: JSON.stringify(dmExport, null, 2),
    });
  }

  const exportId = createPrefixedId("exp");
  const fileName = `omnyo-slack-export-${exportId}.zip`;

  const zipPath = pathInside(
    dataDir,
    join("host-data", "slack-exports", `${exportId}.zip`),
  );

  const sizeBytes = await writeBoundedZipFile(zipPath, zipEntries);
  const fileStats = await stat(zipPath);

  return {
    exportId,
    fileName,
    sizeBytes: fileStats.size || sizeBytes,
    downloadUrl: `/api/v1/plugins/team-chat/http/slack-export/download?id=${encodeURIComponent(exportId)}`,
    stats: {
      users: exportedUsers.length,
      publicChannels: publicExport.length,
      privateChannels: privateExport.length,
      mpims: mpimExport.length,
      dms: dmExport.length,
      messages: totalMessages,
      files: totalFiles,
      pins: totalPins,
      bookmarks: totalBookmarks,
      userGroups: exportedUserGroups.length,
      customEmojis: customEmojiRows.length,
    },
  };
}
