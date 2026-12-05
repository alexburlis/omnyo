import type { TeamChatRole } from "../contract-shared";
import type Database from "better-sqlite3";
import type {
  ChannelBookmark,
  ChannelSummary,
  CustomEmojiSummary,
  MessageSummary,
  TeamChatBootstrap,
  TeamProfile,
  UserGroupSummary,
} from "../contract-shared";
import {
  buildCustomEmojiUrl,
  computeShowSlackImportOffer,
  getLatestSlackImportStatus,
  listVisibleProfiles,
} from "./slack/helpers";
import { prepareCached, readDbChangeStamp } from "./stmt-cache";

export interface TableFlags {
  hasReactions: boolean;
  hasAttachments: boolean;
  hasMentions: boolean;
  hasPins: boolean;
}

export interface MentionLookup {
  userByHandle: ReadonlyMap<string, string>;
  groupMembersByHandle: ReadonlyMap<string, readonly string[]>;
}

export interface CachedChannelPage {
  channel: ChannelSummary;
  messages: MessageSummary[];
  hasMore: boolean;
}

export type CachedBootstrapPayload = Omit<
  TeamChatBootstrap,
  "onlineUserIds" | "initialChannelMessages"
>;

const MAX_CHANNEL_PAGE_CACHE_ENTRIES = 64;

export class TeamChatServerCache {
  private stamp = "";
  private omnyoActiveUserIds: string[] | null = null;
  private mentionLookup: MentionLookup | null = null;
  private userGroups: UserGroupSummary[] | null = null;
  private customEmojis: CustomEmojiSummary[] | null = null;
  private lockedChannelIds: Set<string> | null = null;
  private pinCountsByChannel: Map<string, number> | null = null;
  private bookmarksByChannel: Map<string, ChannelBookmark[]> | null = null;
  private tableFlags: TableFlags | null = null;
  private showSlackImportOfferOwner: boolean | null = null;
  private latestSlackImportStatus:
    | "idle"
    | "scanned"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | null = null;
  private visibleProfilesByViewer = new Map<string, TeamProfile[]>();
  private channelsListByViewer = new Map<string, ChannelSummary[]>();
  private bootstrapByViewer = new Map<string, CachedBootstrapPayload>();
  private channelLatestPage = new Map<string, CachedChannelPage>();
  private myThreadsByViewer = new Map<string, unknown>();

  constructor(private readonly db: Database.Database) {}

  private ensureFresh(): void {
    const current = readDbChangeStamp(this.db);

    if (current !== this.stamp) {
      this.stamp = current;
      this.reset();
    }
  }

  invalidate(): void {
    this.stamp = "";
    this.reset();
  }

  private reset(): void {
    this.omnyoActiveUserIds = null;
    this.mentionLookup = null;
    this.userGroups = null;
    this.customEmojis = null;
    this.lockedChannelIds = null;
    this.pinCountsByChannel = null;
    this.bookmarksByChannel = null;
    this.tableFlags = null;
    this.showSlackImportOfferOwner = null;
    this.latestSlackImportStatus = null;
    this.visibleProfilesByViewer.clear();
    this.channelsListByViewer.clear();
    this.bootstrapByViewer.clear();
    this.channelLatestPage.clear();
    this.myThreadsByViewer.clear();
  }

  getOmnyoActiveUserIds(): string[] {
    this.ensureFresh();

    if (this.omnyoActiveUserIds === null) {
      this.omnyoActiveUserIds = prepareCached<[], { user_id: string }>(
        this.db,
        `SELECT user_id FROM team_profiles WHERE source = 'omnyo' AND revoked_at IS NULL`,
      )
        .all()
        .map((row) => row.user_id);
    }

    return this.omnyoActiveUserIds;
  }

  getMentionLookup(): MentionLookup {
    this.ensureFresh();

    if (this.mentionLookup === null) {
      const profiles = prepareCached<[], { user_id: string; handle: string }>(
        this.db,
        `SELECT user_id, LOWER(handle) AS handle FROM team_profiles WHERE source = 'omnyo'`,
      ).all();

      const userByHandle = new Map<string, string>();

      for (const p of profiles) {
        userByHandle.set(p.handle, p.user_id);
      }

      const groupRows = prepareCached<[], { id: string; handle: string }>(
        this.db,
        `SELECT id, LOWER(handle) AS handle FROM user_groups`,
      ).all();

      const groupMembersByHandle = new Map<string, string[]>();

      if (groupRows.length > 0) {
        const memberRows = prepareCached<
          [],
          { group_id: string; user_id: string }
        >(
          this.db,
          `SELECT ugm.group_id, ugm.user_id
           FROM user_group_members ugm
           JOIN team_profiles tp ON tp.user_id = ugm.user_id
           WHERE tp.source = 'omnyo' AND tp.revoked_at IS NULL`,
        ).all();

        const byGroupId = new Map<string, string[]>();

        for (const row of memberRows) {
          let list = byGroupId.get(row.group_id);

          if (list === undefined) {
            list = [];
            byGroupId.set(row.group_id, list);
          }

          list.push(row.user_id);
        }

        for (const group of groupRows) {
          groupMembersByHandle.set(
            group.handle,
            byGroupId.get(group.id) ?? [],
          );
        }
      }

      this.mentionLookup = { userByHandle, groupMembersByHandle };
    }

    return this.mentionLookup;
  }

  getUserGroups(): UserGroupSummary[] {
    this.ensureFresh();

    if (this.userGroups === null) {
      const groups = prepareCached<
        [],
        {
          id: string;
          handle: string;
          name: string;
          description: string | null;
          created_by: string;
          created_at: number;
        }
      >(
        this.db,
        `SELECT id, handle, name, description, created_by, created_at
         FROM user_groups ORDER BY LOWER(handle) ASC`,
      ).all();

      if (groups.length === 0) {
        this.userGroups = [];
      } else {
        const allMembers = prepareCached<
          [],
          { group_id: string; user_id: string }
        >(this.db, `SELECT group_id, user_id FROM user_group_members`).all();

        const membersByGroup = new Map<string, string[]>();

        for (const row of allMembers) {
          let list = membersByGroup.get(row.group_id);

          if (list === undefined) {
            list = [];
            membersByGroup.set(row.group_id, list);
          }

          list.push(row.user_id);
        }

        this.userGroups = groups.map((g) => ({
          id: g.id,
          handle: g.handle,
          name: g.name,
          description: g.description,
          memberUserIds: membersByGroup.get(g.id) ?? [],
          createdBy: g.created_by,
          createdAt: g.created_at,
        }));
      }
    }

    return this.userGroups;
  }

  getCustomEmojis(): CustomEmojiSummary[] {
    this.ensureFresh();

    if (this.customEmojis === null) {
      this.customEmojis = prepareCached<
        [],
        {
          name: string;
          mime: string;
          created_by: string;
          created_at: number;
        }
      >(
        this.db,
        `SELECT name, mime, created_by, created_at FROM custom_emojis ORDER BY name ASC`,
      )
        .all()
        .map((row) => ({
          name: row.name,
          imageUrl: buildCustomEmojiUrl(row.name),
          mime: row.mime,
          createdBy: row.created_by,
          createdAt: row.created_at,
        }));
    }

    return this.customEmojis;
  }

  getLockedChannelIds(): ReadonlySet<string> {
    this.ensureFresh();

    if (this.lockedChannelIds === null) {
      const rows = prepareCached<[], { channel_id: string }>(
        this.db,
        `SELECT channel_id FROM slack_channel_map WHERE audience_locked = 1`,
      ).all();

      this.lockedChannelIds = new Set(rows.map((r) => r.channel_id));
    }

    return this.lockedChannelIds;
  }

  getPinCountsByChannel(): ReadonlyMap<string, number> {
    this.ensureFresh();

    if (this.pinCountsByChannel === null) {
      const map = new Map<string, number>();

      if (this.getTableFlags().hasPins) {
        const rows = prepareCached<[], { channel_id: string; cnt: number }>(
          this.db,
          `SELECT channel_id, COUNT(*) AS cnt FROM channel_pins GROUP BY channel_id`,
        ).all();

        for (const row of rows) {
          map.set(row.channel_id, row.cnt);
        }
      }

      this.pinCountsByChannel = map;
    }

    return this.pinCountsByChannel;
  }

  getBookmarksByChannel(): ReadonlyMap<string, ChannelBookmark[]> {
    this.ensureFresh();

    if (this.bookmarksByChannel === null) {
      const map = new Map<string, ChannelBookmark[]>();

      const rows = prepareCached<
        [],
        {
          id: string;
          channel_id: string;
          title: string;
          url: string;
          emoji: string | null;
          kind: "link" | "canvas" | "list";
          created_by: string;
          created_at: number;
        }
      >(
        this.db,
        `SELECT id, channel_id, title, url, emoji, kind, created_by, created_at
         FROM channel_bookmarks
         ORDER BY sort_order ASC, created_at ASC`,
      ).all();

      for (const bm of rows) {
        let list = map.get(bm.channel_id);

        if (list === undefined) {
          list = [];
          map.set(bm.channel_id, list);
        }

        list.push({
          id: bm.id,
          channelId: bm.channel_id,
          title: bm.title,
          url: bm.url,
          emoji: bm.emoji,
          kind: bm.kind,
          createdBy: bm.created_by,
          createdAt: bm.created_at,
        });
      }

      this.bookmarksByChannel = map;
    }

    return this.bookmarksByChannel;
  }

  getTableFlags(): TableFlags {
    this.ensureFresh();

    if (this.tableFlags === null) {
      const hasReactions =
        prepareCached<[], { ok: number }>(
          this.db,
          `SELECT 1 AS ok FROM message_reactions LIMIT 1`,
        ).get() !== undefined;

      const hasAttachments =
        prepareCached<[], { ok: number }>(
          this.db,
          `SELECT 1 AS ok FROM attachments WHERE status = 'attached' LIMIT 1`,
        ).get() !== undefined;

      const hasMentions =
        prepareCached<[], { ok: number }>(
          this.db,
          `SELECT 1 AS ok FROM message_mentions LIMIT 1`,
        ).get() !== undefined;

      const hasPins =
        prepareCached<[], { ok: number }>(
          this.db,
          `SELECT 1 AS ok FROM channel_pins LIMIT 1`,
        ).get() !== undefined;

      this.tableFlags = {
        hasReactions,
        hasAttachments,
        hasMentions,
        hasPins,
      };
    }

    return this.tableFlags;
  }

  getShowSlackImportOffer(callerRole: TeamChatRole): boolean {
    if (callerRole !== "owner") return false;
    this.ensureFresh();

    if (this.showSlackImportOfferOwner === null) {
      this.showSlackImportOfferOwner = computeShowSlackImportOffer(
        this.db,
        "owner",
      );
    }

    return this.showSlackImportOfferOwner;
  }

  getLatestSlackImportStatus(
    callerRole: TeamChatRole,
  ): "idle" | "scanned" | "running" | "completed" | "failed" | "cancelled" {
    if (callerRole !== "owner") return "idle";
    this.ensureFresh();

    if (this.latestSlackImportStatus === null) {
      this.latestSlackImportStatus = getLatestSlackImportStatus(this.db);
    }

    return this.latestSlackImportStatus;
  }

  getVisibleProfiles(
    viewerUserId: string,
    viewerRole: TeamChatRole,
  ): TeamProfile[] {
    this.ensureFresh();
    const key = `${viewerRole}:${viewerUserId}`;
    let cached = this.visibleProfilesByViewer.get(key);

    if (cached === undefined) {
      cached = listVisibleProfiles(this.db, viewerUserId, viewerRole);
      this.visibleProfilesByViewer.set(key, cached);
    }

    return cached;
  }

  getChannelsList(
    viewerUserId: string,
    includeArchived: boolean,
    compute: () => ChannelSummary[],
  ): ChannelSummary[] {
    this.ensureFresh();
    const key = `${viewerUserId}:${includeArchived ? 1 : 0}`;
    let cached = this.channelsListByViewer.get(key);

    if (cached === undefined) {
      cached = compute();
      this.channelsListByViewer.set(key, cached);
    }

    return cached;
  }

  getBootstrap(
    viewerUserId: string,
    viewerRole: TeamChatRole,
    compute: () => CachedBootstrapPayload,
  ): CachedBootstrapPayload {
    this.ensureFresh();
    const key = `${viewerRole}:${viewerUserId}`;
    let cached = this.bootstrapByViewer.get(key);

    if (cached === undefined) {
      cached = compute();
      this.bootstrapByViewer.set(key, cached);
    }

    return cached;
  }

  getChannelLatestPage(
    viewerUserId: string,
    channelId: string,
    limit: number,
    compute: () => CachedChannelPage,
  ): CachedChannelPage {
    this.ensureFresh();
    const key = `${viewerUserId}:${channelId}:${limit}`;
    const existing = this.channelLatestPage.get(key);

    if (existing !== undefined) {
      this.channelLatestPage.delete(key);
      this.channelLatestPage.set(key, existing);

      return existing;
    }

    const computed = compute();

    if (this.channelLatestPage.size >= MAX_CHANNEL_PAGE_CACHE_ENTRIES) {
      const oldest = this.channelLatestPage.keys().next().value;

      if (oldest !== undefined) {
        this.channelLatestPage.delete(oldest);
      }
    }

    this.channelLatestPage.set(key, computed);

    return computed;
  }

  getMyThreads<T>(
    viewerUserId: string,
    limit: number,
    compute: () => T,
  ): T {
    this.ensureFresh();
    const key = `${viewerUserId}:${limit}`;
    const existing = this.myThreadsByViewer.get(key) as T | undefined;

    if (existing !== undefined) {
      this.myThreadsByViewer.delete(key);
      this.myThreadsByViewer.set(key, existing);

      return existing;
    }

    const computed = compute();

    if (this.myThreadsByViewer.size >= MAX_CHANNEL_PAGE_CACHE_ENTRIES) {
      const oldest = this.myThreadsByViewer.keys().next().value;

      if (oldest !== undefined) {
        this.myThreadsByViewer.delete(oldest);
      }
    }

    this.myThreadsByViewer.set(key, computed);

    return computed;
  }
}
