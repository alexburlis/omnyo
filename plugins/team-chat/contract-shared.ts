import type { ExperimentalPluginRpcCallerUser } from "@omnyo/plugin-sdk";

export type TeamChatRole = ExperimentalPluginRpcCallerUser["role"];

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

export type ChannelKind = "public" | "private" | "dm";

export interface TeamProfileInput {
  userId: string;
  handle: string;
  displayName: string;
  avatarUrl?: string | null;
  role?: TeamChatRole;
}

export type TeamProfileSource =
  | "omnyo"
  | "slack_import"
  | "slack_bot"
  | "slack_external";

export type SlackClaimState = "unclaimed" | "public_only" | "verified";

export interface TeamProfile {
  userId: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  role: TeamChatRole;
  revokedAt?: number | null;
  source?: TeamProfileSource;
  claimState?: SlackClaimState;
  claimedDisplayName?: string | null;
  claimedHandle?: string | null;
  title?: string | null;
  statusText?: string | null;
  statusEmoji?: string | null;
  timezone?: string | null;
}

export interface AttachmentSummary {
  id: string;
  channelId: string;
  messageId: string | null;
  uploaderUserId: string;
  status: "uploading" | "staged" | "attached" | "deleted";
  fileName: string;
  mime: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  isImage: boolean;
  downloadUrl: string;
}

export interface ReactionSummary {
  emoji: string;
  count: number;
  userIds: string[];
  reactedByMe: boolean;
}

export interface ChannelBookmark {
  id: string;
  channelId: string;
  title: string;
  url: string;
  emoji: string | null;
  kind: "link" | "canvas" | "list";
  createdBy: string;
  createdAt: number;
}

export interface UserGroupSummary {
  id: string;
  handle: string;
  name: string;
  description: string | null;
  memberUserIds: string[];
  createdBy: string;
  createdAt: number;
}

export interface CustomEmojiSummary {
  name: string;
  imageUrl: string;
  mime: string;
  createdBy: string;
  createdAt: number;
}

export interface MessageSummary {
  id: string;
  channelId: string;
  seq: number;
  parentMessageId: string | null;
  broadcastToChannel: boolean;
  authorUserId: string;
  botHandle?: string;
  body: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
  reactions: ReactionSummary[];
  attachments: AttachmentSummary[];
  replyCount: number;
  latestReplyAt: number | null;
  replyParticipantUserIds: string[];
  mentionUserIds: string[];
  mentionsChannel: boolean;
  pinned?: boolean;
  pinnedBy?: string | null;
  pinnedAt?: number | null;
}

export interface ChannelSummary {
  id: string;
  projectId?: string | null;
  kind: ChannelKind;
  slug: string | null;
  name: string | null;
  topic: string | null;
  description?: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
  isMember: boolean;
  muted: boolean;
  lastReadSeq: number;
  latestSeq: number;
  unreadCount: number;
  mentionUnreadCount: number;
  dmPeerUserId: string | null;
  memberUserIds: string[];
  audienceLocked?: boolean;
  isGroupDm?: boolean;
  pinnedCount?: number;
  bookmarks?: ChannelBookmark[];
}

export interface ThreadEntry {
  rootMessage: MessageSummary;
  channelId: string;
  channelName: string;
  channelKind: ChannelKind;
  lastReadSeq: number;
  latestReplySeq: number;
  unreadCount: number;
  replies: MessageSummary[];
}

export type SlackImportScope = "public_only" | "full_with_private_and_dms";

export type SlackImportJobStatus =
  | "uploaded"
  | "scanned"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface SlackPrescanChannel {
  slackChannelId: string;
  name: string;
  slackKind: "public" | "private" | "dm" | "mpim";
  isGeneral: boolean;
  isArchived?: boolean;
  memberCount: number;
  messageCount: number;
  fileCount: number;
  fileBytes: number;
  oversizedCount: number;
  pinCount?: number;
  bookmarkCount?: number;
}

export interface SlackPrescanSummary {
  slackTeamId: string;
  slackTeamName: string;
  exportScope: SlackImportScope;
  dateRangeMinMs: number | null;
  dateRangeMaxMs: number | null;
  publicChannelCount: number;
  privateChannelCount: number;
  dmCount: number;
  mpimCount: number;
  skippedArchivedCount: number;
  archivedChannelCount?: number;
  skippedEmptyOrSlackbotDmCount: number;
  activeHumanUserCount: number;
  botUserCount: number;
  deletedUserCount: number;
  externalUserCount: number;
  totalMessages: number;
  eligibleFileCount: number;
  eligibleFileBytes: number;
  oversizedFileCount: number;
  unknownSizeFileCount: number;
  pinnedMessageCount?: number;
  userGroupCount?: number;
  canvasCount?: number;
  listCount?: number;
  customEmojiCount?: number;
  embeddedFileCount?: number;
  freeDiskBytes: number;
  maxAllowedBudgetBytes: number;
  channels: SlackPrescanChannel[];
}

export interface SlackImportProgress {
  phase: string;
  processedChannels: number;
  totalChannels: number;
  processedMessages: number;
  totalMessages: number;
  downloadedFiles: number;
  downloadedBytes: number;
  skippedFiles: number;
  currentChannelName: string | null;
}

export interface SlackImportJob {
  id: string;
  status: SlackImportJobStatus;
  uploadId: string;
  slackTeamId: string | null;
  slackTeamName: string | null;
  exportScope: SlackImportScope | null;
  perFileCapBytes: number;
  totalBudgetBytes: number;
  summary: SlackPrescanSummary | null;
  progress: SlackImportProgress | null;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface SlackIdentitySummary {
  slackTeamId: string;
  slackUserId: string;
  teamChatUserId: string;
  slackUsername: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  isBot: boolean;
  isDeleted: boolean;
  isExternal: boolean;
  inviteId: string | null;
  expectedGithubLogin: string | null;
  claimState: SlackClaimState;
  claimedUserId: string | null;
  channelCount: number;
  privateChannelCount: number;
  dmCount: number;
}

export interface InitialChannelMessages {
  channelId: string;
  messages: MessageSummary[];
  hasMore: boolean;
}

export interface TeamChatBootstrap {
  currentUserId: string;
  currentUserRole: TeamChatRole;
  botsAvailable?: boolean;
  channels: ChannelSummary[];
  archivedChannels?: ChannelSummary[];
  profiles: TeamProfile[];
  onlineUserIds: string[];
  totalUnreadCount: number;
  mentionOrDmUnreadCount: number;
  totalThreadUnreadCount: number;
  individuallyReadMessageIds?: string[];
  userGroups?: UserGroupSummary[];
  customEmojis?: CustomEmojiSummary[];
  showSlackImportOffer?: boolean;
  slackImportStatus?:
    | "idle"
    | "scanned"
    | "running"
    | "completed"
    | "failed"
    | "cancelled";
  initialChannelMessages?: InitialChannelMessages;
}

export interface SearchResultItem {
  message: MessageSummary;
  channelName: string;
  channelKind: ChannelKind;
  snippet: string;
}

export interface TeamAttentionItem {
  messageId: string;
  channelId: string;
  channelKind: ChannelKind;
  channelName: string | null;
  projectId: string | null;
  authorUserId: string;
  body: string;
  createdAt: number;
  parentMessageId: string | null;
}

export function botTarget(p: import("./bot-contract").BotGrant["profile"]) {
  const {
    assignmentId,
    profileId,
    generation,
    assignmentRevision,
    roleRevision,
    routeRevision,
  } = p;

  return {
    assignmentId,
    profileId,
    generation,
    assignmentRevision,
    roleRevision,
    routeRevision,
  };
}
