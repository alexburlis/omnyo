import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const TEAM_CHAT_PLUGIN_ID = "team-chat";

export const GENERAL_CHANNEL_ID = "ch_general";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export const MAX_UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;

export const MAX_IMPORT_ATTACHMENT_BYTES = 1024 * 1024 * 1024;

export const DEFAULT_IMPORT_ATTACHMENT_BYTES = 100 * 1024 * 1024;

export const DEFAULT_IMPORT_TOTAL_BYTES = 5 * 1024 * 1024 * 1024;

export const MIN_IMPORT_DISK_RESERVE_BYTES = 10 * 1024 * 1024 * 1024;

export const MAX_IMPORT_ZIP_BYTES = 4 * 1024 * 1024 * 1024;

export const INLINE_RASTER_MIMES = new Map<string, string>([
  ["png", "image/png"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
  ["gif", "image/gif"],
]);

export const QUICK_REACTION_EMOJIS = [
  "👍",
  "❤️",
  "😂",
  "🚀",
  "👀",
  "✅",
] as const;

export const channelKindSchema = z.enum(["public", "private", "dm"]);

export type ChannelKind = z.infer<typeof channelKindSchema>;

export const teamProfileInputSchema = z.object({
  userId: z.string().min(1),
  handle: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string().nullable().optional(),
  role: z.enum(["owner", "member"]).optional(),
});

export type TeamProfileInput = z.infer<typeof teamProfileInputSchema>;

export const teamProfileSourceSchema = z.enum([
  "omnyo",
  "slack_import",
  "slack_bot",
  "slack_external",
]);

export type TeamProfileSource = z.infer<typeof teamProfileSourceSchema>;

export const slackClaimStateSchema = z.enum([
  "unclaimed",
  "public_only",
  "verified",
]);

export type SlackClaimState = z.infer<typeof slackClaimStateSchema>;

export const teamProfileSchema = z.object({
  userId: z.string().min(1),
  handle: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string().nullable(),
  role: z.enum(["owner", "member"]),
  revokedAt: z.number().int().nullable().optional(),
  source: teamProfileSourceSchema.optional(),
  claimState: slackClaimStateSchema.optional(),
  claimedDisplayName: z.string().nullable().optional(),
  claimedHandle: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  statusText: z.string().nullable().optional(),
  statusEmoji: z.string().nullable().optional(),
  timezone: z.string().nullable().optional(),
});

export type TeamProfile = z.infer<typeof teamProfileSchema>;

export const attachmentSummarySchema = z.object({
  id: z.string(),
  channelId: z.string(),
  messageId: z.string().nullable(),
  uploaderUserId: z.string(),
  status: z.enum(["uploading", "staged", "attached", "deleted"]),
  fileName: z.string(),
  mime: z.string(),
  sizeBytes: z.number().int(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  isImage: z.boolean(),
  downloadUrl: z.string(),
});

export type AttachmentSummary = z.infer<typeof attachmentSummarySchema>;

export const reactionSummarySchema = z.object({
  emoji: z.string(),
  count: z.number().int(),
  userIds: z.array(z.string()),
  reactedByMe: z.boolean(),
});

export type ReactionSummary = z.infer<typeof reactionSummarySchema>;

export const channelBookmarkSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  title: z.string(),
  url: z.string(),
  emoji: z.string().nullable(),
  kind: z.enum(["link", "canvas", "list"]),
  createdBy: z.string(),
  createdAt: z.number().int(),
});

export type ChannelBookmark = z.infer<typeof channelBookmarkSchema>;

export const userGroupSchema = z.object({
  id: z.string(),
  handle: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  memberUserIds: z.array(z.string()),
  createdBy: z.string(),
  createdAt: z.number().int(),
});

export type UserGroupSummary = z.infer<typeof userGroupSchema>;

export const customEmojiSchema = z.object({
  name: z.string(),
  imageUrl: z.string(),
  mime: z.string(),
  createdBy: z.string(),
  createdAt: z.number().int(),
});

export type CustomEmojiSummary = z.infer<typeof customEmojiSchema>;

export const messageSummarySchema = z.object({
  id: z.string(),
  channelId: z.string(),
  seq: z.number().int(),
  parentMessageId: z.string().nullable(),
  broadcastToChannel: z.boolean(),
  authorUserId: z.string(),
  body: z.string(),
  createdAt: z.number().int(),
  editedAt: z.number().int().nullable(),
  deletedAt: z.number().int().nullable(),
  reactions: z.array(reactionSummarySchema),
  attachments: z.array(attachmentSummarySchema),
  replyCount: z.number().int(),
  latestReplyAt: z.number().int().nullable(),
  replyParticipantUserIds: z.array(z.string()),
  mentionUserIds: z.array(z.string()),
  mentionsChannel: z.boolean(),
  pinned: z.boolean().optional(),
  pinnedBy: z.string().nullable().optional(),
  pinnedAt: z.number().int().nullable().optional(),
});

export type MessageSummary = z.infer<typeof messageSummarySchema>;

export const channelSummarySchema = z.object({
  id: z.string(),
  kind: channelKindSchema,
  slug: z.string().nullable(),
  name: z.string().nullable(),
  topic: z.string().nullable(),
  description: z.string().nullable().optional(),
  createdBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  archivedAt: z.number().int().nullable(),
  isMember: z.boolean(),
  muted: z.boolean(),
  lastReadSeq: z.number().int(),
  latestSeq: z.number().int(),
  unreadCount: z.number().int(),
  mentionUnreadCount: z.number().int(),
  dmPeerUserId: z.string().nullable(),
  memberUserIds: z.array(z.string()),
  audienceLocked: z.boolean().optional(),
  isGroupDm: z.boolean().optional(),
  pinnedCount: z.number().int().optional(),
  bookmarks: z.array(channelBookmarkSchema).optional(),
});

export type ChannelSummary = z.infer<typeof channelSummarySchema>;

export const threadEntrySchema = z.object({
  rootMessage: messageSummarySchema,
  channelId: z.string(),
  channelName: z.string(),
  channelKind: channelKindSchema,
  lastReadSeq: z.number().int(),
  latestReplySeq: z.number().int(),
  unreadCount: z.number().int(),
  replies: z.array(messageSummarySchema),
});

export type ThreadEntry = z.infer<typeof threadEntrySchema>;

export const bootstrapInputSchema = z
  .object({
    profiles: z.array(teamProfileInputSchema).optional(),
    displayName: z.string().optional(),
    handle: z.string().optional(),
  })
  .nullable()
  .optional();

export const slackImportScopeSchema = z.enum([
  "public_only",
  "full_with_private_and_dms",
]);

export type SlackImportScope = z.infer<typeof slackImportScopeSchema>;

export const slackImportStatusSchema = z.enum([
  "uploaded",
  "scanned",
  "running",
  "completed",
  "failed",
  "cancelled",
]);

export type SlackImportJobStatus = z.infer<typeof slackImportStatusSchema>;

export const slackPrescanChannelSchema = z.object({
  slackChannelId: z.string(),
  name: z.string(),
  slackKind: z.enum(["public", "private", "dm", "mpim"]),
  isGeneral: z.boolean(),
  isArchived: z.boolean().optional(),
  memberCount: z.number().int(),
  messageCount: z.number().int(),
  fileCount: z.number().int(),
  fileBytes: z.number().int(),
  oversizedCount: z.number().int(),
  pinCount: z.number().int().optional(),
  bookmarkCount: z.number().int().optional(),
});

export type SlackPrescanChannel = z.infer<typeof slackPrescanChannelSchema>;

export const slackPrescanSummarySchema = z.object({
  slackTeamId: z.string(),
  slackTeamName: z.string(),
  exportScope: slackImportScopeSchema,
  dateRangeMinMs: z.number().int().nullable(),
  dateRangeMaxMs: z.number().int().nullable(),
  publicChannelCount: z.number().int(),
  privateChannelCount: z.number().int(),
  dmCount: z.number().int(),
  mpimCount: z.number().int(),
  skippedArchivedCount: z.number().int(),
  archivedChannelCount: z.number().int().optional(),
  skippedEmptyOrSlackbotDmCount: z.number().int(),
  activeHumanUserCount: z.number().int(),
  botUserCount: z.number().int(),
  deletedUserCount: z.number().int(),
  externalUserCount: z.number().int(),
  totalMessages: z.number().int(),
  eligibleFileCount: z.number().int(),
  eligibleFileBytes: z.number().int(),
  oversizedFileCount: z.number().int(),
  unknownSizeFileCount: z.number().int(),
  pinnedMessageCount: z.number().int().optional(),
  userGroupCount: z.number().int().optional(),
  canvasCount: z.number().int().optional(),
  listCount: z.number().int().optional(),
  customEmojiCount: z.number().int().optional(),
  embeddedFileCount: z.number().int().optional(),
  freeDiskBytes: z.number().int(),
  maxAllowedBudgetBytes: z.number().int(),
  channels: z.array(slackPrescanChannelSchema),
});

export type SlackPrescanSummary = z.infer<typeof slackPrescanSummarySchema>;

export const slackImportProgressSchema = z.object({
  phase: z.string(),
  processedChannels: z.number().int(),
  totalChannels: z.number().int(),
  processedMessages: z.number().int(),
  totalMessages: z.number().int(),
  downloadedFiles: z.number().int(),
  downloadedBytes: z.number().int(),
  skippedFiles: z.number().int(),
  currentChannelName: z.string().nullable(),
});

export type SlackImportProgress = z.infer<typeof slackImportProgressSchema>;

export const slackImportJobSchema = z.object({
  id: z.string(),
  status: slackImportStatusSchema,
  uploadId: z.string(),
  slackTeamId: z.string().nullable(),
  slackTeamName: z.string().nullable(),
  exportScope: slackImportScopeSchema.nullable(),
  perFileCapBytes: z.number().int(),
  totalBudgetBytes: z.number().int(),
  summary: slackPrescanSummarySchema.nullable(),
  progress: slackImportProgressSchema.nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  completedAt: z.number().int().nullable(),
});

export type SlackImportJob = z.infer<typeof slackImportJobSchema>;

export const slackIdentitySummarySchema = z.object({
  slackTeamId: z.string(),
  slackUserId: z.string(),
  teamChatUserId: z.string(),
  slackUsername: z.string(),
  displayName: z.string(),
  email: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  isBot: z.boolean(),
  isDeleted: z.boolean(),
  isExternal: z.boolean(),
  inviteId: z.string().nullable(),
  expectedGithubLogin: z.string().nullable(),
  claimState: slackClaimStateSchema,
  claimedUserId: z.string().nullable(),
  channelCount: z.number().int(),
  privateChannelCount: z.number().int(),
  dmCount: z.number().int(),
});

export type SlackIdentitySummary = z.infer<typeof slackIdentitySummarySchema>;

export const bootstrapOutputSchema = z.object({
  currentUserId: z.string(),
  currentUserRole: z.enum(["owner", "member"]),
  channels: z.array(channelSummarySchema),
  archivedChannels: z.array(channelSummarySchema).optional(),
  profiles: z.array(teamProfileSchema),
  onlineUserIds: z.array(z.string()),
  totalUnreadCount: z.number().int(),
  mentionOrDmUnreadCount: z.number().int(),
  totalThreadUnreadCount: z.number().int(),
  userGroups: z.array(userGroupSchema).optional(),
  customEmojis: z.array(customEmojiSchema).optional(),
  showSlackImportOffer: z.boolean().optional(),
  slackImportStatus: z
    .enum(["idle", "scanned", "running", "completed", "failed", "cancelled"])
    .optional(),
});

export type TeamChatBootstrap = z.infer<typeof bootstrapOutputSchema>;

export const searchResultItemSchema = z.object({
  message: messageSummarySchema,
  channelName: z.string(),
  channelKind: channelKindSchema,
  snippet: z.string(),
});

export type SearchResultItem = z.infer<typeof searchResultItemSchema>;

export const teamChatRpcContract = defineRpcContract({
  bootstrap: {
    input: bootstrapInputSchema,
    output: bootstrapOutputSchema,
  },
  "channels.list": {
    input: z
      .object({ includeArchived: z.boolean().optional() })
      .nullable()
      .optional(),
    output: z.object({ channels: z.array(channelSummarySchema) }),
  },
  "channels.create": {
    input: z.object({
      kind: z.enum(["public", "private"]),
      name: z.string().trim().min(1).max(64),
      topic: z.string().trim().max(500).optional(),
      description: z.string().trim().max(500).optional(),
      memberUserIds: z.array(z.string().min(1)).optional(),
    }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.update": {
    input: z.object({
      channelId: z.string().min(1),
      name: z.string().trim().min(1).max(64).optional(),
      topic: z.string().trim().max(500).nullable().optional(),
      description: z.string().trim().max(500).nullable().optional(),
      muted: z.boolean().optional(),
    }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.join": {
    input: z.object({ channelId: z.string().min(1) }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.leave": {
    input: z.object({ channelId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "channels.archive": {
    input: z.object({ channelId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "channels.unarchive": {
    input: z.object({ channelId: z.string().min(1) }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.openDm": {
    input: z.object({
      peerUserId: z.string().min(1),
      peerProfile: teamProfileInputSchema.optional(),
    }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.openGroupDm": {
    input: z.object({
      memberUserIds: z.array(z.string().min(1)).min(2).max(20),
    }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "channels.inviteMember": {
    input: z.object({
      channelId: z.string().min(1),
      userId: z.string().min(1),
      profile: teamProfileInputSchema.optional(),
    }),
    output: z.object({ channel: channelSummarySchema }),
  },
  "messages.list": {
    input: z.object({
      channelId: z.string().min(1),
      beforeSeq: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    output: z.object({
      channel: channelSummarySchema,
      messages: z.array(messageSummarySchema),
      hasMore: z.boolean(),
    }),
  },
  "messages.send": {
    input: z.object({
      channelId: z.string().min(1),
      body: z.string().max(20_000),
      parentMessageId: z.string().min(1).optional(),
      broadcastToChannel: z.boolean().optional(),
      attachmentIds: z.array(z.string().min(1)).max(10).optional(),
    }),
    output: z.object({ message: messageSummarySchema }),
  },
  "messages.edit": {
    input: z.object({
      messageId: z.string().min(1),
      body: z.string().trim().min(1).max(20_000),
    }),
    output: z.object({ message: messageSummarySchema }),
  },
  "messages.delete": {
    input: z.object({
      messageId: z.string().min(1),
    }),
    output: z.object({
      message: messageSummarySchema,
    }),
  },
  "messages.getThread": {
    input: z.object({
      rootMessageId: z.string().min(1),
    }),
    output: z.object({
      rootMessage: messageSummarySchema,
      replies: z.array(messageSummarySchema),
      channelId: z.string(),
      channelName: z.string(),
      channelKind: channelKindSchema,
    }),
  },
  "reactions.toggle": {
    input: z.object({
      messageId: z.string().min(1),
      emoji: z.string().trim().min(1).max(32),
    }),
    output: z.object({
      messageId: z.string(),
      channelId: z.string(),
      parentMessageId: z.string().nullable(),
      reactions: z.array(reactionSummarySchema),
    }),
  },
  "reads.mark": {
    input: z.object({
      channelId: z.string().min(1),
      seq: z.number().int().min(0),
    }),
    output: z.object({
      channelId: z.string(),
      lastReadSeq: z.number().int(),
    }),
  },
  "threads.listMine": {
    input: z
      .object({ limit: z.number().int().min(1).max(100).optional() })
      .optional(),
    output: z.object({
      threads: z.array(threadEntrySchema),
      totalThreadUnreadCount: z.number().int(),
    }),
  },
  "threads.markRead": {
    input: z.object({
      rootMessageId: z.string().min(1),
      lastReadSeq: z.number().int().min(0),
    }),
    output: z.object({
      rootMessageId: z.string(),
      lastReadSeq: z.number().int(),
    }),
  },
  "search.messages": {
    input: z.object({
      query: z.string().trim().min(1).max(200),
      channelId: z.string().min(1).optional(),
      includeArchived: z.boolean().optional(),
      authorUserId: z.string().min(1).optional(),
      hasFile: z.boolean().optional(),
      onlyPinned: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    output: z.object({ results: z.array(searchResultItemSchema) }),
  },
  "messages.pin": {
    input: z.object({ messageId: z.string().min(1) }),
    output: z.object({ message: messageSummarySchema }),
  },
  "messages.unpin": {
    input: z.object({ messageId: z.string().min(1) }),
    output: z.object({ message: messageSummarySchema }),
  },
  "pins.list": {
    input: z.object({ channelId: z.string().min(1) }),
    output: z.object({ messages: z.array(messageSummarySchema) }),
  },
  "bookmarks.create": {
    input: z.object({
      channelId: z.string().min(1),
      title: z.string().trim().min(1).max(120),
      url: z.string().trim().min(1).max(2048),
      emoji: z.string().trim().max(32).nullable().optional(),
      kind: z.enum(["link", "canvas", "list"]).optional(),
    }),
    output: z.object({ bookmark: channelBookmarkSchema }),
  },
  "bookmarks.delete": {
    input: z.object({ bookmarkId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "userGroups.list": {
    input: z.object({}).nullable().optional(),
    output: z.object({ groups: z.array(userGroupSchema) }),
  },
  "userGroups.create": {
    input: z.object({
      handle: z.string().trim().min(1).max(48),
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(240).nullable().optional(),
      memberUserIds: z.array(z.string().min(1)).optional(),
    }),
    output: z.object({ group: userGroupSchema }),
  },
  "userGroups.update": {
    input: z.object({
      groupId: z.string().min(1),
      handle: z.string().trim().min(1).max(48).optional(),
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().trim().max(240).nullable().optional(),
      memberUserIds: z.array(z.string().min(1)).optional(),
    }),
    output: z.object({ group: userGroupSchema }),
  },
  "userGroups.delete": {
    input: z.object({ groupId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "emojis.list": {
    input: z.object({}).nullable().optional(),
    output: z.object({ emojis: z.array(customEmojiSchema) }),
  },
  "emojis.delete": {
    input: z.object({ name: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "profile.updateStatus": {
    input: z.object({
      title: z.string().trim().max(120).nullable().optional(),
      statusText: z.string().trim().max(120).nullable().optional(),
      statusEmoji: z.string().trim().max(32).nullable().optional(),
      timezone: z.string().trim().max(80).nullable().optional(),
    }),
    output: z.object({ profile: teamProfileSchema }),
  },
  "attachments.delete": {
    input: z.object({ attachmentId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "members.prune": {
    input: z.object({ userId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "slackImport.getState": {
    input: z.object({}).nullable().optional(),
    output: z.object({
      job: slackImportJobSchema.nullable(),
      identities: z.array(slackIdentitySummarySchema),
      skippedFilesCount: z.number().int(),
      showFirstRunOffer: z.boolean(),
      freeDiskBytes: z.number().int(),
      maxAllowedBudgetBytes: z.number().int(),
    }),
  },
  "slackImport.prescan": {
    input: z.object({
      uploadId: z.string().min(1),
      includeArchived: z.boolean().optional(),
    }),
    output: z.object({
      jobId: z.string(),
      summary: slackPrescanSummarySchema,
    }),
  },
  "slackImport.start": {
    input: z.object({
      jobId: z.string().min(1),
      perFileCapBytes: z
        .number()
        .int()
        .min(1)
        .max(MAX_IMPORT_ATTACHMENT_BYTES)
        .optional(),
      totalBudgetBytes: z.number().int().min(0).optional(),
      selectedChannelIds: z.array(z.string().min(1)).optional(),
      includeArchived: z.boolean().optional(),
    }),
    output: z.object({
      job: slackImportJobSchema,
    }),
  },
  "slackImport.cancel": {
    input: z.object({ jobId: z.string().min(1) }),
    output: z.object({ ok: z.literal(true) }),
  },
  "slackImport.dismiss": {
    input: z
      .object({ jobId: z.string().min(1).optional() })
      .nullable()
      .optional(),
    output: z.object({ ok: z.literal(true) }),
  },
  "slackImport.recordInvites": {
    input: z.object({
      invites: z.array(
        z.object({
          slackTeamId: z.string().min(1),
          slackUserId: z.string().min(1),
          inviteId: z.string().min(1),
          expectedGithubLogin: z.string().nullable().optional(),
        }),
      ),
    }),
    output: z.object({ ok: z.literal(true) }),
  },
  "slackImport.claimIdentity": {
    input: z.object({
      slackTeamId: z.string().min(1),
      slackUserId: z.string().min(1),
      targetUserId: z.string().min(1),
    }),
    output: z.object({
      identity: slackIdentitySummarySchema,
    }),
  },
  "slackImport.reconcileAcceptedInvites": {
    input: z.object({
      acceptances: z.array(
        z.object({
          inviteId: z.string().min(1),
          expectedGithubLogin: z.string().nullable(),
          acceptedByUserId: z.string().min(1),
          acceptedByGithubLogin: z.string().nullable(),
          revokedAt: z.number().int().nullable(),
        }),
      ),
    }),
    output: z.object({
      reconciledCount: z.number().int(),
    }),
  },
  "slackImport.exportSkippedCsv": {
    input: z.object({ jobId: z.string().min(1) }),
    output: z.object({
      fileName: z.string(),
      csv: z.string(),
      count: z.number().int(),
    }),
  },
  "slackExport.create": {
    input: z
      .object({
        includeArchived: z.boolean().optional(),
        includePrivateAndDms: z.boolean().optional(),
        includeFiles: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    output: z.object({
      exportId: z.string(),
      fileName: z.string(),
      sizeBytes: z.number().int(),
      downloadUrl: z.string(),
      stats: z.object({
        users: z.number().int(),
        publicChannels: z.number().int(),
        privateChannels: z.number().int(),
        mpims: z.number().int(),
        dms: z.number().int(),
        messages: z.number().int(),
        files: z.number().int(),
        pins: z.number().int(),
        bookmarks: z.number().int(),
        userGroups: z.number().int(),
        customEmojis: z.number().int(),
      }),
    }),
  },
});
