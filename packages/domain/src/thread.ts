import { threadMessageSourceSchema } from "./system-message.js";
import { z } from "zod";
import { threadAttentionSchema } from "./thread-attention.js";
import { threadWorkSummarySchema } from "./thread-work.js";
import { threadCreateOriginSchema } from "./thread-create-origin.js";
import { environmentWorkspaceDisplayKindSchema } from "./environment.js";
import { gitCheckoutRefSchema } from "./git-checkout.js";
import {
  queuedMessageFailureReasonSchema,
  queuedMessagePayloadSchema,
  queuedMessageWaitingOnSchema,
} from "./queued-message.js";
import {
  promptInputSchema,
  permissionModeSchema,
  reasoningLevelSchema,
  serviceTierSchema,
} from "./shared-types.js";
import { threadStatusSchema, threadStatusValues } from "./thread-status.js";
import { threadOriginKindSchema } from "./thread-origin-kind.js";
import { threadVisibilitySchema } from "./thread-visibility.js";
import { claudeProfileBindingSchema } from "./claude-profile.js";

export { threadStatusSchema, threadStatusValues } from "./thread-status.js";

export type { ThreadStatus } from "./thread-status.js";

export { threadOriginKindSchema } from "./thread-origin-kind.js";

export type { ThreadOriginKind } from "./thread-origin-kind.js";

const threadRuntimeDisplayStatusValues = [
  ...threadStatusValues,
  "provisioning",
  "waiting-for-host",
] as const;

const threadRuntimeDisplayStatusSchema = z.enum(
  threadRuntimeDisplayStatusValues,
);

export type ThreadRuntimeDisplayStatus = z.infer<
  typeof threadRuntimeDisplayStatusSchema
>;

export const threadRuntimeStateSchema = z.object({
  displayStatus: threadRuntimeDisplayStatusSchema,
});

export type ThreadRuntimeState = z.infer<typeof threadRuntimeStateSchema>;

export const threadActivityStateSchema = z.object({
  activeWorkflowCount: z.number().int().nonnegative(),
  activeBackgroundAgentCount: z.number().int().nonnegative(),
  activeBackgroundCommandCount: z.number().int().nonnegative(),
  activePlanModeCount: z.number().int().nonnegative(),
  activeGoalCount: z.number().int().nonnegative(),
  activeSubagentCount: z.number().int().nonnegative(),
});

export type ThreadActivityState = z.infer<typeof threadActivityStateSchema>;

const workspaceStateValues = [
  "clean",
  "untracked",
  "dirty_uncommitted",
  "committed_unmerged",
  "dirty_and_committed_unmerged",
] as const;

const workspaceStateSchema = z.enum(workspaceStateValues);

const workspaceFileStatusKindSchema = z.enum([
  "M",
  "A",
  "D",
  "R",
  "C",
  "U",
  "??",
  "?",
]);

export type WorkspaceFileStatusKind = z.infer<
  typeof workspaceFileStatusKindSchema
>;

const workspaceFileStatusSchema = z.object({
  path: z.string(),
  status: workspaceFileStatusKindSchema,
  insertions: z.number().nullable(),
  deletions: z.number().nullable(),
});

export type WorkspaceFileStatus = z.infer<typeof workspaceFileStatusSchema>;

const workspaceCommitSummarySchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authoredAt: z.number(),
});

export type WorkspaceCommitSummary = z.infer<
  typeof workspaceCommitSummarySchema
>;

const workspaceChangeStatsSchema = z.object({
  insertions: z.number(),
  deletions: z.number(),
  lineStatsComplete: z.boolean(),
  fileCount: z.number().int().nonnegative(),
  files: z.array(workspaceFileStatusSchema),
});

export type WorkspaceChangeStats = z.infer<typeof workspaceChangeStatsSchema>;

const workspaceWorkingTreeSchema = workspaceChangeStatsSchema.extend({
  hasUncommittedChanges: z.boolean(),
  state: workspaceStateSchema,
});

export type WorkspaceWorkingTree = z.infer<typeof workspaceWorkingTreeSchema>;

const workspaceBranchSchema = z.object({
  currentBranch: z.string().nullable(),
  defaultBranch: z.string(),
});

const workspaceMergeBaseSchema = workspaceChangeStatsSchema.extend({
  mergeBaseBranch: z.string(),
  baseRef: z.string().nullable(),
  aheadCount: z.number(),
  behindCount: z.number(),
  squashMergeCheckComplete: z.boolean(),
  hasCommittedUnmergedChanges: z.boolean(),
  commits: z.array(workspaceCommitSummarySchema),
});

export type WorkspaceMergeBase = z.infer<typeof workspaceMergeBaseSchema>;

export const workspaceStatusSchema = z.object({
  /** Ephemeral hints only. File content stays behind the normal authorized diff reads. */
  editReview: z
    .object({
      environmentId: z.string(),
      peers: z.array(z.string()).max(4),
      shared: z
        .array(
          z.object({
            path: z.string(),
            line: z.number().int().positive(),
            revision: z.string(),
            addedDigest: z.string(),
          }),
        )
        .max(8),
    })
    .optional(),
  workingTree: workspaceWorkingTreeSchema,
  checkout: gitCheckoutRefSchema,
  branch: workspaceBranchSchema,
  mergeBase: workspaceMergeBaseSchema.nullable(),
});

export type WorkspaceStatus = z.infer<typeof workspaceStatusSchema>;

const gitHostPullRequestCheckStatusSchema = z.enum([
  "queued",
  "in_progress",
  "completed",
  "unknown",
]);

export type GitHostPullRequestCheckStatus = z.infer<
  typeof gitHostPullRequestCheckStatusSchema
>;

const gitHostPullRequestCheckConclusionSchema = z.enum([
  "success",
  "failure",
  "cancelled",
  "skipped",
  "neutral",
  "timed_out",
  "action_required",
  "startup_failure",
  "stale",
  "unknown",
]);

export type GitHostPullRequestCheckConclusion = z.infer<
  typeof gitHostPullRequestCheckConclusionSchema
>;

const gitHostPullRequestCheckSchema = z
  .object({
    name: z.string().min(1),
    status: gitHostPullRequestCheckStatusSchema,
    conclusion: gitHostPullRequestCheckConclusionSchema.nullable(),
    url: z.string().url().nullable(),
    startedAt: z.string().datetime().nullable(),
  })
  .strict();

export type GitHostPullRequestCheck = z.infer<
  typeof gitHostPullRequestCheckSchema
>;

const gitHostPullRequestReviewDecisionSchema = z.enum([
  "APPROVED",
  "CHANGES_REQUESTED",
  "REVIEW_REQUIRED",
]);

export type GitHostPullRequestReviewDecision = z.infer<
  typeof gitHostPullRequestReviewDecisionSchema
>;

const gitHostPullRequestMergeStateStatusSchema = z.enum([
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
]);

export type GitHostPullRequestMergeStateStatus = z.infer<
  typeof gitHostPullRequestMergeStateStatusSchema
>;

const gitHostPullRequestMergeableSchema = z.enum([
  "CONFLICTING",
  "MERGEABLE",
  "UNKNOWN",
]);

export type GitHostPullRequestMergeable = z.infer<
  typeof gitHostPullRequestMergeableSchema
>;

export const gitHostPullRequestSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.enum(["OPEN", "CLOSED", "MERGED"]),
    url: z.string().url(),
    isDraft: z.boolean(),
    autoMerge: z.boolean(),
    inMergeQueue: z.boolean().nullable(),
    baseRefName: z.string(),
    headRefName: z.string(),
    updatedAt: z.string().datetime(),
    checks: z.array(gitHostPullRequestCheckSchema),
    reviewDecision: gitHostPullRequestReviewDecisionSchema.nullable(),
    reviewRequestCount: z.number().int().nonnegative(),
    mergeStateStatus: gitHostPullRequestMergeStateStatusSchema.nullable(),
    mergeable: gitHostPullRequestMergeableSchema.nullable(),
  })
  .strict();

export type GitHostPullRequest = z.infer<typeof gitHostPullRequestSchema>;

const pullRequestStateSchema = z.enum(["draft", "open", "merged", "closed"]);

export type PullRequestState = z.infer<typeof pullRequestStateSchema>;

const threadPullRequestChecksStateSchema = z.enum([
  "passing",
  "failing",
  "pending",
  "no_checks",
  "unknown",
]);

export type ThreadPullRequestChecksState = z.infer<
  typeof threadPullRequestChecksStateSchema
>;

const threadPullRequestChecksSchema = z
  .object({
    state: threadPullRequestChecksStateSchema,
    totalCount: z.number().int().nonnegative(),
    passedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    pendingCount: z.number().int().nonnegative(),
  })
  .strict();

export type ThreadPullRequestChecks = z.infer<
  typeof threadPullRequestChecksSchema
>;

const threadPullRequestReviewStateSchema = z.enum([
  "approved",
  "changes_requested",
  "review_required",
  "review_requested",
  "none",
]);

export type ThreadPullRequestReviewState = z.infer<
  typeof threadPullRequestReviewStateSchema
>;

const threadPullRequestReviewSchema = z
  .object({
    state: threadPullRequestReviewStateSchema,
    reviewRequestCount: z.number().int().nonnegative(),
  })
  .strict();

export type ThreadPullRequestReview = z.infer<
  typeof threadPullRequestReviewSchema
>;

const threadPullRequestMergeabilityStateSchema = z.enum([
  "mergeable",
  "conflicts",
  "blocked",
  "draft",
  "unknown",
]);

export type ThreadPullRequestMergeabilityState = z.infer<
  typeof threadPullRequestMergeabilityStateSchema
>;

const threadPullRequestMergeabilitySchema = z
  .object({
    state: threadPullRequestMergeabilityStateSchema,
    mergeStateStatus: gitHostPullRequestMergeStateStatusSchema.nullable(),
    mergeable: gitHostPullRequestMergeableSchema.nullable(),
  })
  .strict();

export type ThreadPullRequestMergeability = z.infer<
  typeof threadPullRequestMergeabilitySchema
>;

const threadPullRequestAttentionStateSchema = z.enum([
  "checks_failed",
  "checks_pending",
  "changes_requested",
  "review_requested",
  "conflicts",
  "blocked",
  "draft",
  "queued",
  "ready_to_merge",
  "merged",
  "closed",
  "none",
]);

export type ThreadPullRequestAttentionState = z.infer<
  typeof threadPullRequestAttentionStateSchema
>;

export const threadPullRequestSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    state: pullRequestStateSchema,
    url: z.string().url(),
    baseRefName: z.string(),
    headRefName: z.string(),
    updatedAt: z.string().datetime(),
    autoMerge: z.boolean(),
    inMergeQueue: z.boolean().nullable(),
    checks: threadPullRequestChecksSchema,
    review: threadPullRequestReviewSchema,
    mergeability: threadPullRequestMergeabilitySchema,
    attention: threadPullRequestAttentionStateSchema,
  })
  .strict();

export type ThreadPullRequest = z.infer<typeof threadPullRequestSchema>;

export const threadQueuedMessageSchema = z.object({
  id: z.string(),
  origin: threadCreateOriginSchema.nullable(),
  originPluginId: z.string().nullable(),
  initiator: z.enum(["user", "agent", "system"]),
  messageSource: threadMessageSourceSchema.optional(),
  senderThreadId: z.string().nullable(),

  threadId: z.string(),
  content: z.array(promptInputSchema),
  model: z.string().min(1),
  reasoningLevel: reasoningLevelSchema,
  permissionMode: permissionModeSchema,
  serviceTier: serviceTierSchema,
  groupWithNext: z.boolean(),

  sendAt: z.number().int().nonnegative().nullable(),

  waitingOn: queuedMessageWaitingOnSchema.nullable(),

  failureReason: queuedMessageFailureReasonSchema.nullable(),
  payload: queuedMessagePayloadSchema,

  editable: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type ThreadQueuedMessage = z.infer<typeof threadQueuedMessageSchema>;

export const threadSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  environmentId: z.string().nullable(),
  providerId: z.string(),
  claudeProfileBinding: claudeProfileBindingSchema.nullable().default(null),
  title: z.string().nullable(),
  titleFallback: z.string().nullable(),
  sectionId: z.string().nullable(),
  groupId: z.string().nullable(),
  status: threadStatusSchema,
  parentThreadId: z.string().nullable(),
  lifecycleOwnerThreadId: z.string().nullable(),
  sourceThreadId: z.string().nullable(),
  originKind: threadOriginKindSchema.nullable(),
  originPluginId: z.string().nullable(),
  visibility: threadVisibilitySchema,
  pluginHome: z.boolean(),
  quiet: z.boolean(),
  archivedAt: z.number().nullable(),
  pinnedAt: z.number().nullable(),
  shelvedAt: z.number().nullable(),
  deletedAt: z.number().nullable(),
  lastReadAt: z.number().nullable(),
  latestAttentionAt: z.number(),
  lastMessageAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type Thread = z.infer<typeof threadSchema>;

export const threadWithRuntimeSchema = threadSchema.extend({
  runtime: threadRuntimeStateSchema,
});

export type ThreadWithRuntime = z.infer<typeof threadWithRuntimeSchema>;

export const threadQueuedWorkValues = ["none", "waiting", "failed"] as const;

export const threadQueuedWorkSchema = z.enum(threadQueuedWorkValues);

export type ThreadQueuedWork = z.infer<typeof threadQueuedWorkSchema>;

export const threadListEntrySchema = threadWithRuntimeSchema.extend({
  agentLaunched: z.boolean().optional(),
  serviceTier: serviceTierSchema.optional(),
  work: threadWorkSummarySchema.nullable().default(null),
  attention: threadAttentionSchema.optional(),
  activity: threadActivityStateSchema,
  queuedWork: threadQueuedWorkSchema,
  pinSortKey: z.string().nullable(),
  shelfSortKey: z.string().nullable(),
  hasPendingInteraction: z.boolean(),
  environmentHostId: z.string().nullable(),
  environmentName: z.string().nullable(),
  environmentBranchName: z.string().nullable(),
  environmentPath: z.string().nullable(),
  environmentProviderId: z.string().nullable(),
  environmentIsWorktree: z.boolean().nullable(),
  environmentWorkspaceDisplayKind: environmentWorkspaceDisplayKindSchema,
});

export type ThreadListEntry = z.infer<typeof threadListEntrySchema>;
