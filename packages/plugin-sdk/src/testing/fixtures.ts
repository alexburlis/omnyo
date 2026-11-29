import type {
  PluginApi,
  MessageDispatchHookContext,
  PluginAgentConfigurationContext,
  PluginThreadEventPayloads,
} from "@omnyo/plugin-sdk";

type HostResponse = Awaited<
  ReturnType<PluginApi["sdk"]["hosts"]["list"]>
>[number];

type ThreadResponse = PluginThreadEventPayloads["thread.created"]["thread"];

type QueueEntry = PluginThreadEventPayloads["message.queued"]["entry"];

type TurnFailedEvent = PluginThreadEventPayloads["turn.failed"];

type ThreadIdleEvent = PluginThreadEventPayloads["thread.idle"];

type ProjectResponse = MessageDispatchHookContext["project"];

type EnvironmentResponse = NonNullable<
  MessageDispatchHookContext["environment"]
>;

type PendingInteraction =
  PluginThreadEventPayloads["interaction.pending"]["interaction"];

type AttentionQuestion = Awaited<
  ReturnType<PluginApi["sdk"]["experimental_attention"]["history"]>
>["questions"][number];

type PluginAgentConfigurationContextOverrides = {
  pluginMetadata?: PluginAgentConfigurationContext["pluginMetadata"];
  thread?: Partial<PluginAgentConfigurationContext["thread"]>;
  project?: Partial<PluginAgentConfigurationContext["project"]>;
  environment?: Partial<PluginAgentConfigurationContext["environment"]>;
  host?: Partial<PluginAgentConfigurationContext["host"]>;
  provider?: Omit<
    Partial<PluginAgentConfigurationContext["provider"]>,
    "capabilities"
  > & {
    capabilities?: Partial<
      PluginAgentConfigurationContext["provider"]["capabilities"]
    >;
  };
  origin?: Partial<PluginAgentConfigurationContext["origin"]>;
};

type MessageDispatchHookContextOverrides = Omit<
  Partial<MessageDispatchHookContext>,
  | "thread"
  | "project"
  | "environment"
  | "host"
  | "input"
  | "requestedExecution"
  | "executionSources"
  | "queuedMessages"
> & {
  thread?: Partial<MessageDispatchHookContext["thread"]>;
  project?: Partial<MessageDispatchHookContext["project"]>;
  environment?: Partial<
    NonNullable<MessageDispatchHookContext["environment"]>
  > | null;
  host?: Partial<NonNullable<MessageDispatchHookContext["host"]>> | null;
  input?: Partial<MessageDispatchHookContext["input"]>;
  requestedExecution?: Partial<
    MessageDispatchHookContext["requestedExecution"]
  >;
  executionSources?: Partial<MessageDispatchHookContext["executionSources"]>;
  queuedMessages?: Partial<
    MessageDispatchHookContext["queuedMessages"][number]
  >[];
};

/**
 * A complete, deterministic host response for faking `api.sdk.hosts.list()`
 * and environment-provider contexts. Override only the fields the test cares
 * about. If the contract grows a required field, this builder fails
 * typecheck — update the default here.
 */
export function makeHostResponse(
  overrides: Partial<HostResponse> = {},
): HostResponse {
  return {
    id: "host-1",
    name: "Test host",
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
    lastSeenAt: null,
    lastRejectedProtocolVersion: null,
    runtimeVersion: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/**
 * A complete, deterministic `ThreadResponse` for thread lifecycle event
 * payloads (`harness.emitThreadEvent`). Defaults are the minimal idle
 * thread; override the fields the test cares about. If the contract grows a
 * required field, this builder fails typecheck — update the default here.
 */
export function makeThreadResponse(
  overrides: Partial<ThreadResponse> = {},
): ThreadResponse {
  return {
    id: "thread-1",
    projectId: "project-1",
    environmentId: null,
    providerId: "test-provider",
    claudeProfileBinding: null,
    title: null,
    titleFallback: null,
    sectionId: null,
    groupId: null,
    status: "idle",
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
    latestAttentionAt: 0,
    lastMessageAt: null,
    createdAt: 0,
    updatedAt: 0,
    runtime: { displayStatus: "idle" },
    work: null,
    activeBackgroundAgentCount: 0,
    canRestoreEnvironment: false,
    canSpawnChild: true,
    queuedMessageCount: 0,
    experimental_maintenance: null,
    ...overrides,
  };
}

/**
 * A complete, deterministic context for conditional agent configuration.
 * Defaults describe a standard project on an unmanaged local environment;
 * override the fields the test cares about. If the contract grows a required
 * field, this builder fails typecheck — update the default here.
 */
export function makePluginAgentConfigurationContext(
  overrides: PluginAgentConfigurationContextOverrides = {},
): PluginAgentConfigurationContext {
  const context: PluginAgentConfigurationContext = {
    pluginMetadata: {},
    thread: {
      id: "thread-test",
      title: null,
      parentThreadId: null,
      sourceThreadId: null,
      experimental_visibility: "visible",
    },
    project: {
      id: "project-test",
      kind: "standard",
      name: "Test project",
      gitRemoteUrl: null,
    },
    environment: {
      id: "environment-test",
      name: null,
      path: "/tmp/test",
      branchName: null,
      workspaceProvisionType: null,
    },
    host: { id: "host-test", name: "Test host" },
    provider: {
      id: "test-provider",
      model: "test-model",
      capabilities: { supportsNativeUserQuestion: false },
    },
    origin: { kind: null, pluginId: null },
  };

  return {
    pluginMetadata: overrides.pluginMetadata ?? context.pluginMetadata,
    thread: { ...context.thread, ...overrides.thread },
    project: { ...context.project, ...overrides.project },
    environment: { ...context.environment, ...overrides.environment },
    host: { ...context.host, ...overrides.host },
    provider: {
      ...context.provider,
      ...overrides.provider,
      capabilities: {
        ...context.provider.capabilities,
        ...overrides.provider?.capabilities,
      },
    },
    origin: { ...context.origin, ...overrides.origin },
  };
}

/**
 * A complete, deterministic context for the `message.dispatch` hook. Defaults
 * describe a first inline dispatch before an environment or host is selected;
 * override the fields the test cares about. If the contract grows a required
 * field, this builder fails typecheck — update the default here.
 */
export function makeMessageDispatchHookContext(
  overrides: MessageDispatchHookContextOverrides = {},
): MessageDispatchHookContext {
  const context: MessageDispatchHookContext = {
    thread: makeThreadResponse({ status: "pending" }),
    project: {
      id: "project-1",
      kind: "standard",
      name: "Test project",
      gitRemoteUrl: null,
      createdAt: 0,
      updatedAt: 0,
    },
    environment: null,
    host: null,
    input: { blocks: [], text: "Test message" },
    requestedExecution: {
      providerId: "test-provider",
      model: null,
      reasoningLevel: null,
      serviceTier: null,
      permissionMode: null,
    },
    executionSources: {
      providerId: null,
      model: null,
      reasoningLevel: null,
      serviceTier: null,
      permissionMode: null,
    },
    attempt: "start-turn",
    initiator: "user",
    senderThreadId: null,
    queuedMessages: [],
    experimental_submission: null,
    origin: null,
    originPluginId: null,
    parentThreadId: null,
    environmentIntent: null,
  };

  const environmentDefaults: NonNullable<
    MessageDispatchHookContext["environment"]
  > = {
    id: "environment-1",
    name: null,
    projectId: "project-1",
    hostId: "host-1",
    path: "/tmp/test",
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: null,
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    workspaceProvisionType: null,
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
  };

  const hostDefaults = makeHostResponse();
  const project = { ...context.project, ...overrides.project };

  const host =
    overrides.host === undefined
      ? context.host
      : overrides.host === null
        ? null
        : { ...hostDefaults, ...overrides.host };

  const environment =
    overrides.environment === undefined
      ? context.environment
      : overrides.environment === null
        ? null
        : {
            ...environmentDefaults,
            projectId: project.id,
            hostId: host?.id ?? environmentDefaults.hostId,
            ...overrides.environment,
          };

  const thread = {
    ...context.thread,
    projectId: project.id,
    environmentId: environment?.id ?? null,
    ...overrides.thread,
  };

  return {
    ...context,
    ...overrides,
    thread,
    project,
    environment,
    host,
    input: { ...context.input, ...overrides.input },
    requestedExecution: {
      ...context.requestedExecution,
      ...overrides.requestedExecution,
    },
    executionSources: {
      ...context.executionSources,
      ...overrides.executionSources,
    },
    queuedMessages: (overrides.queuedMessages ?? context.queuedMessages).map(
      (message) => makeQueueEntry({ threadId: thread.id, ...message }),
    ),
  };
}

/**
 * A complete, deterministic queued row for the `message.*` event payloads
 * and for faking `sdk.threads.queuedMessages.list`. Defaults are a live inline
 * row on this plugin's wait; override what the test is about. If the
 * contract grows a required field, this builder fails typecheck — update the
 * default here.
 */
export function makeQueueEntry(
  overrides: Partial<QueueEntry> = {},
): QueueEntry {
  return {
    id: "queued_1",
    origin: null,
    originPluginId: null,
    initiator: "user",
    senderThreadId: null,
    threadId: "thread-1",
    content: [{ type: "text", text: "Queued turn", mentions: [] }],
    model: "test-model",
    reasoningLevel: "medium",
    permissionMode: "auto",
    serviceTier: "default",
    groupWithNext: false,
    sendAt: null,
    waitingOn: {
      kind: "plugin",
      pluginId: "test-plugin",
      reason: "Waiting",
    },
    failureReason: null,
    payload: { kind: "inline" },
    editable: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/**
 * A complete, deterministic `turn.failed` payload. Defaults are a first attempt
 * that failed inside a provider turn with neither structured error info nor
 * rate limits — the shape a retry policy must handle before it handles the
 * interesting ones. If the contract grows a required field, this builder fails
 * typecheck — update the default here.
 */
export function makeTurnFailedEvent(
  overrides: Partial<TurnFailedEvent> = {},
): TurnFailedEvent {
  return {
    threadId: "thread-1",
    requestId: "creq_2222222222",
    turnId: "turn-1",
    errorInfo: null,
    inputAccepted: true,
    rateLimits: null,
    attemptNumber: 1,
    ...overrides,
  };
}

/** Deterministic `Project` fixture derived from the host SDK contract. */
export function makeProjectResponse(
  overrides: Partial<ProjectResponse> = {},
): ProjectResponse {
  return {
    id: "project-1",
    kind: "standard",
    name: "Test project",
    gitRemoteUrl: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/** Deterministic `Environment` fixture derived from the host SDK contract. */
export function makeEnvironmentResponse(
  overrides: Partial<EnvironmentResponse> = {},
): EnvironmentResponse {
  return {
    id: "environment-1",
    name: null,
    projectId: "project-1",
    hostId: "host-1",
    path: "/tmp/test",
    isGitRepo: true,
    isWorktree: false,
    branchName: "main",
    baseBranch: null,
    defaultBranch: "main",
    mergeBaseBranch: null,
    environmentProviderId: null,
    environmentProviderSelection: null,
    environmentProviderInstanceKey: null,
    lifecycle: { phase: "active", retireAt: null, teardown: null },
    hostLifecycle: "active",
    managed: false,
    workspaceProvisionType: null,
    status: "ready",
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

/** Deterministic `thread.idle` event fixture. */
export function makeThreadIdleEvent(
  overrides: Partial<ThreadIdleEvent> & {
    thread?: Partial<ThreadResponse>;
  } = {},
): ThreadIdleEvent {
  const { thread, ...rest } = overrides;

  return {
    thread: makeThreadResponse({ status: "idle", ...thread }),
    lastAssistantText: null,
    ...rest,
  };
}

/** Deterministic provider `user_question` pending interaction fixture. */
export function makePendingInteraction(
  overrides: Partial<PendingInteraction> & { prompt?: string } = {},
): PendingInteraction {
  const { prompt = "Proceed?", ...rest } = overrides;
  const threadId = rest.threadId ?? "thread-1";

  return {
    id: `interaction-${threadId}`,
    threadId,
    status: "pending",
    statusReason: null,
    createdAt: 1,
    expiresAt: null,
    resolvedAt: null,
    turnId: `turn-${threadId}`,
    providerId: "codex",
    providerThreadId: `provider-${threadId}`,
    providerRequestId: `request-${threadId}`,
    origin: {
      kind: "provider",
      providerId: "codex",
      providerThreadId: `provider-${threadId}`,
      providerRequestId: `request-${threadId}`,
    },
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "question-1",
          prompt,
          multiSelect: false,
          allowFreeText: true,
        },
      ],
    },
    resolution: null,
    ...rest,
  } as PendingInteraction;
}

/** Deterministic native `AttentionQuestion` fixture. */
export function makeAttentionQuestion(
  overrides: Partial<AttentionQuestion> & {
    prompt?: string;
    mode?: AttentionQuestion["question"]["mode"];
  } = {},
): AttentionQuestion {
  const {
    prompt = "Proceed?",
    mode = "optional",
    question,
    ...rest
  } = overrides;

  const threadId = rest.threadId ?? "thread-1";

  return {
    id: `question-${threadId}`,
    threadId,
    revision: 1,
    question: {
      key: null,
      prompt,
      context: null,
      shortLabel: "Choice",
      mode,
      multiSelect: false,
      allowFreeText: true,
      additiveNotes: true,
      delegable: false,
      options: [],
      ...question,
    },
    state: "open",
    answer: null,
    queuedMessageId: null,
    answeredBy: null,
    createdAt: 0,
    updatedAt: 0,
    ...rest,
  };
}
