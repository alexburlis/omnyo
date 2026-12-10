import { vi } from "vitest";
import {
  isApprovalPendingInteractionResolution,
  isPluginExtensionInteractionResolution,
  isUserQuestionPendingInteractionResolution,
  type Environment,
  type Host,
  type PendingInteractionApprovalDecision,
  type Project,
  type ProviderPendingInteraction,
  type ResolvedThreadExecutionOptions,
  type Thread,
} from "@omnyo/domain";
import type {
  HostProviderCliStatusResponse,
  SystemAppUpdateStatus,
  ThreadTimelineResponse,
  TimelineRow,
  TimelineRowBase,
  TimelineUserConversationRow,
} from "@omnyo/server-contract";

interface TimelineBaseArgs {
  id: string;
  sourceSeqStart: number;
  sourceSeqEnd?: number;
  startedAt?: number;
  createdAt?: number;
}

interface MakeThreadArgs extends Partial<Thread> {
  id: string;
  projectId: string;
  providerId: string;
}

interface MakeEnvironmentArgs extends Partial<Environment> {
  id: string;
  projectId: string;
  hostId: string;
}

type MakePendingInteractionArgs = Partial<
  Omit<ProviderPendingInteraction, "payload" | "resolution">
> & {
  id: string;
  providerId: string;
  threadId: string;
  payload?: ProviderPendingInteraction["payload"];
  resolution?: ProviderPendingInteraction["resolution"];
};

export function makeTimelineBase(args: TimelineBaseArgs): TimelineRowBase {
  return {
    id: args.id,
    threadId: "thread-log",
    turnId: null,
    sourceSeqStart: args.sourceSeqStart,
    sourceSeqEnd: args.sourceSeqEnd ?? args.sourceSeqStart,
    startedAt: args.startedAt ?? args.createdAt ?? args.sourceSeqStart,
    createdAt: args.createdAt ?? args.sourceSeqStart,
  };
}

export function makeEmptyTimelineGetMock() {
  return vi.fn(async () => makeTimelineResponse([]));
}

export function makeDefaultExecutionOptionsGetMock(
  options: ResolvedThreadExecutionOptions | null = null,
) {
  return vi.fn(
    async (): Promise<ResolvedThreadExecutionOptions | null> => options,
  );
}

export function makeTimelineResponse(
  rows: TimelineRow[],
): ThreadTimelineResponse {
  return {
    rows,
    contextBoundarySeq: null,
    completedTurnDisplay: "collapse",
    activePromptMode: null,
    activeThinking: null,
    activeWorkflows: [],
    activeBackgroundCommands: [],
    pendingTodos: null,
    goal: null,
    providerCommands: null,
    sessionOptions: null,
    modelFallback: null,
    maxSeq: 0,
    timelinePage: {
      kind: "latest",
      segmentLimit: 20,
      returnedSegmentCount: rows.length > 0 ? 1 : 0,
      hasOlderRows: false,
      olderCursor: null,
    },
  };
}

export function makePendingSteerTimelineRow(): TimelineUserConversationRow {
  return {
    ...makeTimelineBase({
      id: "pending-steer-1",
      sourceSeqStart: 12,
    }),
    kind: "conversation",
    messageSeq: 12,
    role: "user",
    text: "Please switch to the safer plan",
    attachments: null,
    mentions: [],
    initiator: "user",
    senderThreadId: null,
    systemMessageKind: "unlabeled",
    systemMessageSubject: null,
    turnRequest: {
      clientRequestId: null,
      isGrouped: false,
      kind: "steer",
      status: "pending",
    },
  };
}

export function makeThread(overrides: MakeThreadArgs): Thread {
  return {
    claudeProfileBinding: null,
    status: "idle",
    title: null,
    titleFallback: null,
    sectionId: null,
    groupId: null,
    environmentId: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    originKind: null,
    originPluginId: null,
    visibility: "visible",
    pluginHome: false,
    quiet: false,
    archivedAt: null,
    pinnedAt: null,
    shelvedAt: null,
    deletedAt: null,
    lastReadAt: null,
    latestAttentionAt: Date.now(),
    lastMessageAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

export function makeEnvironment(overrides: MakeEnvironmentArgs): Environment {
  return {
    name: null,
    path: "/tmp/environment",
    isGitRepo: true,
    isWorktree: false,
    branchName: "omnyo/thread",
    defaultBranch: "main",
    baseBranch: null,
    mergeBaseBranch: null,
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    workspaceProvisionType: null,
    status: "ready",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

export function makePendingInteraction(
  overrides: MakePendingInteractionArgs,
): ProviderPendingInteraction {
  const suffix = overrides.id.startsWith("int-")
    ? overrides.id.slice("int-".length)
    : overrides.id;

  const { payload, resolution = null, ...rest } = overrides;

  const base = {
    createdAt: Date.now(),
    providerRequestId: `request-${suffix}`,
    providerThreadId: `provider-thread-${suffix}`,
    turnId: `turn-${suffix}`,
    resolvedAt: null,
    status: "pending" as const,
    statusReason: null,
    ...rest,
  };

  if (payload === undefined || payload.kind === "approval") {
    if (
      resolution !== null &&
      !isApprovalPendingInteractionResolution(resolution)
    ) {
      throw new Error("An approval fixture takes an approval resolution");
    }

    return {
      ...base,
      payload: payload ?? {
        kind: "approval",
        subject: {
          kind: "command",
          itemId: "item-1",
          command: "git push",
          cwd: "/tmp/project",
          actions: [],
          sessionGrant: null,
        },
        reason: "Approve command",
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
      },
      resolution,
    };
  }

  if (payload.kind === "user_question") {
    if (
      resolution !== null &&
      !isUserQuestionPendingInteractionResolution(resolution)
    ) {
      throw new Error("A user-question fixture takes a user answer");
    }

    return { ...base, payload, resolution };
  }

  if (
    resolution !== null &&
    !isPluginExtensionInteractionResolution(resolution)
  ) {
    throw new Error("A plugin request fixture takes a request answer");
  }

  return { ...base, payload, resolution };
}

export function makeCommandApprovalPayload(
  itemId: string,
  availableDecisions: PendingInteractionApprovalDecision[] = [
    "allow_once",
    "allow_for_session",
    "deny",
  ],
): ProviderPendingInteraction["payload"] {
  return {
    kind: "approval",
    subject: {
      kind: "command",
      itemId,
      command: "git push",
      cwd: "/tmp/project",
      actions: [],
      sessionGrant: null,
    },
    reason: "Approve command",
    availableDecisions,
  };
}

export function makeFileChangeApprovalPayload(
  itemId: string,
): ProviderPendingInteraction["payload"] {
  return {
    kind: "approval",
    subject: {
      kind: "file_change",
      itemId,
      writeScope: null,
      sessionGrant: null,
    },
    reason: "Approve file changes",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
  };
}

export function makeUserQuestionPayload(): ProviderPendingInteraction["payload"] {
  return {
    kind: "user_question",
    questions: [
      {
        id: "question-1",
        prompt: "Which deployment path?",
        shortLabel: "Path",
        multiSelect: false,
        options: [
          { value: "staging", label: "Staging" },
          { value: "production", label: "Production" },
        ],
        allowFreeText: true,
      },
    ],
  };
}

export function makeMultiUserQuestionPayload(): ProviderPendingInteraction["payload"] {
  return {
    kind: "user_question",
    questions: [
      {
        id: "question-1",
        prompt: "Which deployment path?",
        shortLabel: "Path",
        multiSelect: false,
        options: [
          { value: "staging", label: "Staging" },
          { value: "production", label: "Production" },
        ],
        allowFreeText: false,
      },
      {
        id: "question-2",
        prompt: "Any rollout notes?",
        shortLabel: "Notes",
        multiSelect: false,
        allowFreeText: true,
      },
    ],
  };
}

export function makePermissionGrantApprovalPayload(
  itemId: string,
): ProviderPendingInteraction["payload"] {
  return {
    kind: "approval",
    subject: {
      kind: "permission_grant",
      itemId,
      toolName: null,
      permissions: {
        network: { enabled: true },
        fileSystem: {
          read: ["/tmp/project/README.md"],
          write: ["/tmp/project/notes.md"],
        },
      },
    },
    reason: "Grant workspace access",
    availableDecisions: ["allow_once", "allow_for_session", "deny"],
  };
}

export function makeHost(
  overrides: Partial<Host> & { id: string; name: string },
): Host {
  return {
    type: "persistent",
    status: "connected",
    machineProviderId: null,
    lifecycle: {
      phase: "active",
      suspendedAt: null,
      message: null,
      pendingLog: "",
      teardown: null,
    },
    maxPermissionMode: "full",
    availability: "available",
    lastSeenAt: 1_700_000_000_000,
    lastRejectedProtocolVersion: null,
    runtimeVersion: null,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

export function makeProject(
  overrides: Partial<Project> & { id: string; name: string },
): Project {
  return {
    kind: "standard",
    gitRemoteUrl: null,
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

export function makeAppUpdateStatus(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: {
      channel: "latest",
      commit: null,
      commitCount: null,
      subjects: [],
      version: "0.0.33",
    },
    blocked: null,
    current: { commit: null, version: "0.0.32" },
    installsWhenIdle: false,
    lastResult: null,
    newTurnsPausedForUpdate: false,
    runningThreadCount: 0,
    support: { kind: "supported", mode: "private" },
    ...overrides,
  };
}

export function makeProviderCliStatus(args: {
  codexNeedsUpdate: boolean;
}): HostProviderCliStatusResponse {
  const base = {
    executablePath: "/usr/local/bin/cli",
    installed: true,
    installSource: "npmGlobal" as const,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    versionUnsupported: false,
  };

  return {
    codex: {
      ...base,
      displayName: "Codex",
      executableName: "codex",
      currentVersion: "0.140.0",
      latestVersion: args.codexNeedsUpdate ? "0.141.0" : "0.140.0",
      needsUpdate: args.codexNeedsUpdate,
      installAction: args.codexNeedsUpdate
        ? {
            kind: "update" as const,
            label: "Update" as const,
            command: "codex update",
          }
        : null,
    },
    "claude-code": {
      ...base,
      displayName: "Claude Code",
      executableName: "claude",
      currentVersion: "2.0.14",
      latestVersion: "2.0.14",
      needsUpdate: false,
      installAction: null,
    },
    "acp-cursor": {
      ...base,
      displayName: "Cursor",
      executableName: "agent",
      currentVersion: null,
      latestVersion: null,
      installed: false,
      needsUpdate: false,
      installAction: null,
    },
  };
}
