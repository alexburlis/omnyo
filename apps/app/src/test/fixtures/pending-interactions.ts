import type {
  ApprovalPendingInteraction,
  PluginPendingInteraction,
  UserQuestionPendingInteraction,
} from "@omnyo/domain";

export function pendingInteraction(
  overrides: Partial<UserQuestionPendingInteraction> = {},
): UserQuestionPendingInteraction {
  return {
    id: "ask-one",
    threadId: "thr_main",
    turnId: "turn-one",
    providerId: "codex",
    providerThreadId: "provider-thread",
    providerRequestId: "request-one",
    status: "pending",
    statusReason: null,
    createdAt: Date.now() - 120_000,
    resolvedAt: null,
    resolution: null,
    payload: {
      kind: "user_question",
      questions: [
        {
          id: "path",
          prompt: "Which path should I take?",
          multiSelect: false,
          allowFreeText: true,
          options: [],
        },
      ],
    },
    ...overrides,
  };
}

export function commandApprovalInteraction(): ApprovalPendingInteraction {
  return {
    ...pendingInteraction(),
    resolution: null,
    id: "command-ask",
    payload: {
      kind: "approval",
      reason: null,
      availableDecisions: ["allow_once", "deny"],
      subject: {
        kind: "command",
        itemId: "command-call",
        command: "echo hello",
        cwd: null,
        actions: [],
        sessionGrant: null,
      },
    },
  };
}

export function nonblockingPluginInteraction(): PluginPendingInteraction {
  return {
    id: "optional-request",
    threadId: "thr_main",
    turnId: null,
    origin: { kind: "plugin", pluginId: "example", rendererId: "request" },
    status: "pending",
    statusReason: null,
    createdAt: Date.now(),
    expiresAt: null,
    resolvedAt: null,
    resolution: null,
    payload: { kind: "plugin", title: "Optional input", data: null },
  };
}
