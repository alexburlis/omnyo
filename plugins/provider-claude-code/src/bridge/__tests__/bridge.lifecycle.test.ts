import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_JSON_RPC_ERRORS } from "@omnyo/plugin-sdk/provider-bridge";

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
  createAssistantToolUseMessage,
  createAuthenticationErrorMessage,
  createClaudeBridgeTestEnv,
  createControlledClaudeQuery,
  createErrorResultMessage,
  createSuccessfulResultMessage,
  createSystemInitMessage,
  defaultModelsResponse,
  getBridgeErrorMessages,
  getProviderThreadId,
  invokeBridgeHooks,
  isApprovalInteraction,
  isRecord,
  readNextPrompt,
  readNextPromptText,
} from "./bridge-test-harness.js";

describe("bridge session lifecycle and updates", () => {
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

  it("includes captured Claude stderr when the SDK stream fails", async () => {
    const threadId = "thread-sdk-stderr-error";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    env
      .latestOptions()
      .stderr?.(
        "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\n",
      );
    env.queries[0]?.fail(new Error("Claude Code process exited with code 1"));
    await env.flushWork();

    const errorMessages = getBridgeErrorMessages(env.session.messages);
    expect(errorMessages).toHaveLength(1);
    expect(errorMessages[0]).toContain(
      "Claude Code process exited with code 1",
    );
    expect(errorMessages[0]).toContain("Claude Code stderr:");
    expect(errorMessages[0]).toContain(
      "cannot be used with root/sudo privileges",
    );
    await env.stop(threadId);
  });

  it("passes thread/start max reasoningLevel through to Claude SDK effort and thinking display", async () => {
    const threadId = "thread-reasoning";
    await env.session.startThread({
      threadId,
      options: claudeOptions("accept-edits-ask", { reasoningLevel: "max" }),
      extra: { instructionMode: "append" },
    });

    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({
          effort: "max",
          thinking: { type: "adaptive", display: "summarized" },
        }),
      }),
    );
    await env.stop(threadId);
  });

  it.each([
    {
      name: "thread/start",
      mode: "accept-edits",
      preset: "accept-edits-deny",
      threadId: "thread-roots",
    },
    {
      name: "thread/resume",
      mode: "auto",
      preset: "auto-deny",
      threadId: "thread-resume-roots",
      providerThreadId: "provider-thread-roots",
    },
  ] as const)(
    "passes $name additional workspace-write roots to Claude SDK options",
    async (testCase) => {
      const options = claudeOptions(testCase.preset, {
        providerOptions: {
          workflowsEnabled: false,
          additionalWorkspaceWriteRoots: [
            "/repo/.git/worktrees/bb13",
            "/repo/.git/objects",
          ],
        },
      });

      if (testCase.name === "thread/start") {
        await env.session.startThread({
          threadId: testCase.threadId,
          options,
          extra: { instructionMode: "append" },
        });
      } else {
        await env.session.resumeThread({
          threadId: testCase.threadId,
          providerThreadId: testCase.providerThreadId,
          options,
          extra: { instructionMode: "append" },
        });
      }

      expect(queryMock).toHaveBeenCalledWith(
        expect.objectContaining({
          options: expect.objectContaining({
            permissionMode: testCase.mode === "auto" ? "auto" : "acceptEdits",
            additionalDirectories: [
              "/repo/.git/worktrees/bb13",
              "/repo/.git/objects",
            ],
            sandbox: expect.objectContaining({
              filesystem: {
                allowWrite: ["/repo/.git/worktrees/bb13", "/repo/.git/objects"],
              },
            }),
          }),
        }),
      );
      await env.stop(testCase.threadId);
    },
  );

  it.each([
    {
      instructionMode: "append",
      expectedSystemPrompt: (instructions: string) => ({
        type: "preset",
        preset: "claude_code",
        append: instructions,
        snapshot: false,
      }),
    },
    {
      instructionMode: "replace",
      expectedSystemPrompt: (instructions: string) => ({
        type: "custom",
        prompt: instructions,
        snapshot: false,
      }),
    },
  ] as const)(
    "sends each resume's current $instructionMode instructions instead of the session's recorded system prompt",
    async ({ instructionMode, expectedSystemPrompt }) => {
      const threadId = `thread-resume-instructions-${instructionMode}`;

      const startOpts = (instructions: string) =>
        claudeOptions("accept-edits-ask", { instructions });

      const { providerThreadId } = await env.session.startThread({
        threadId,
        options: startOpts("Plugin instructions v1"),
        extra: { instructionMode },
      });

      expect(env.latestOptions().systemPrompt).toEqual(
        expectedSystemPrompt("Plugin instructions v1"),
      );
      await env.stop(threadId);

      await env.session.resumeThread({
        threadId,
        providerThreadId,
        options: startOpts("Plugin instructions v2"),
        extra: { instructionMode },
      });
      expect(env.latestOptions()).toMatchObject({
        resume: providerThreadId,
        systemPrompt: expectedSystemPrompt("Plugin instructions v2"),
      });
      await env.stop(threadId);

      await env.session.resumeThread({
        threadId,
        providerThreadId,
        options: startOpts("Plugin instructions v2"),
        extra: { instructionMode },
      });
      expect(env.queries).toHaveLength(3);
      expect(env.latestOptions()).toMatchObject({
        resume: providerThreadId,
        systemPrompt: expectedSystemPrompt("Plugin instructions v2"),
      });
      await env.stop(threadId);
    },
  );

  it("returns an existing live same-provider thread/resume session", async () => {
    const threadId = "thread-resume-idempotent";
    const providerThreadId = "provider-thread-idempotent";

    const first = await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });

    expect(getProviderThreadId(first)).toBe(providerThreadId);
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(env.latestOptions()).toMatchObject({ resume: providerThreadId });

    const duplicate = await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });

    expect(getProviderThreadId(duplicate)).toBe(providerThreadId);
    expect(queryMock).toHaveBeenCalledTimes(1);
    expect(env.queries).toHaveLength(1);
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
    await env.stop(threadId);
  });

  it("rebuilds for enforcement changes but applies model changes live", async () => {
    const threadId = "thread-resume-reconfigure-permissions";

    const { providerThreadId } = await env.session.startThread({
      threadId,
      options: claudeOptions("full"),
      extra: { instructionMode: "append" },
    });

    expect(env.queries).toHaveLength(1);
    expect(env.latestOptions()).not.toHaveProperty("sandbox");

    await env.session.resumeThread({
      threadId,
      providerThreadId,
      options: claudeOptions("accept-edits-ask"),
      extra: { instructionMode: "append" },
    });
    expect(env.queries).toHaveLength(2);
    expect(env.queries[0]?.close).toHaveBeenCalledTimes(1);
    expect(env.latestOptions()).toMatchObject({
      permissionMode: "acceptEdits",
      resume: providerThreadId,
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: true,
      },
    });

    await env.session.resumeThread({
      threadId,
      providerThreadId,
      options: claudeOptions("auto-deny"),
      extra: { instructionMode: "append" },
    });
    expect(env.queries).toHaveLength(3);
    expect(env.queries[1]?.close).toHaveBeenCalledTimes(1);
    expect(env.latestOptions()).toMatchObject({
      permissionMode: "auto",
      resume: providerThreadId,
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: true,
      },
    });

    await env.session.resumeThread({
      threadId,
      providerThreadId,
      options: claudeOptions("auto-deny", { model: "claude-opus-4-1" }),
      extra: { instructionMode: "append" },
    });
    expect(env.queries).toHaveLength(3);
    expect(env.queries[2]?.close).not.toHaveBeenCalled();
    expect(env.queries[2]?.setModel).toHaveBeenCalledWith("claude-opus-4-1");
    await env.stop(threadId);
  });

  it("keeps a live Claude session across an escalation-only resume change", async () => {
    const threadId = "thread-resume-escalation-only";
    const providerThreadId = "provider-thread-escalation-only";

    await env.session.resumeThread({
      threadId,
      providerThreadId,
      options: claudeOptions("accept-edits-ask"),
      extra: { instructionMode: "append" },
    });
    expect(env.queries).toHaveLength(1);

    await env.session.resumeThread({
      threadId,
      providerThreadId,
      options: claudeOptions("accept-edits-deny"),
      extra: { instructionMode: "append" },
    });
    expect(env.queries).toHaveLength(1);
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
    await env.stop(threadId);
  });

  it("keeps the resumed session id when Claude fails before announcing a session", async () => {
    const threadId = "thread-failed-startup";
    const savedSessionId = "saved-session";

    await env.session.resumeThread({
      threadId,
      providerThreadId: savedSessionId,
      extra: { instructionMode: "append" },
    });

    const turnPromise = env.session.startTurn({
      threadId,
      providerThreadId: savedSessionId,
      text: "first",
    });

    await readNextPrompt(env.latestCall());
    await turnPromise;
    env.queries[0]?.emit(
      createErrorResultMessage(
        "unsaved-session",
        ["organization settings unavailable"],
        "00000000-0000-4000-8000-000000000005",
      ),
    );
    await env.flushWork();
    expect(
      env.session.messages.filter((m) => m.method === "thread/identity"),
    ).not.toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({
          providerThreadId: "unsaved-session",
        }),
      }),
    );
    expect(contextQueryMock).not.toHaveBeenCalled();
  });

  it.each(["chromeEnabled", "disable1MContext", "allowModelFallback"])(
    "restarts the Claude process before the next turn when %s changes",
    async (setting) => {
      const threadId = `thread-${setting}`;
      await env.session.startThread({
        threadId,
        options: claudeOptions("accept-edits-ask", {
          providerOptions: { workflowsEnabled: false, [setting]: true },
        }),
        extra: { instructionMode: "append" },
      });

      if (setting === "chromeEnabled") {
        expect(env.latestOptions().extraArgs).toEqual({
          chrome: null,
          "replay-user-messages": null,
        });
      } else if (setting === "disable1MContext") {
        expect(env.latestOptions().env?.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBe(
          "1",
        );
      } else {
        expect(env.latestOptions().env).toMatchObject({
          CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
          CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "0",
        });
        expect(env.latestOptions().settings).toMatchObject({
          switchModelsOnFlag: true,
          env: {
            CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
            CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "0",
          },
        });
      }

      const turn1 = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "same setting",
        options: claudeOptions("accept-edits-ask", {
          providerOptions: { workflowsEnabled: false, [setting]: true },
        }),
      });

      await readNextPrompt(env.latestCall());
      await turn1;
      expect(env.queries).toHaveLength(1);
      env.queries[0]?.emit(createSystemInitMessage(threadId));
      env.queries[0]?.emit(createSuccessfulResultMessage(threadId));
      await env.flushWork();

      const turn2 = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "setting turned off",
        options: claudeOptions("accept-edits-ask", {
          providerOptions: { workflowsEnabled: false, [setting]: false },
        }),
      });

      await env.flushWork();
      expect(env.queries).toHaveLength(2);
      expect(env.queries[0]?.close).toHaveBeenCalled();
      expect(env.latestOptions()).toMatchObject({ resume: threadId });
      expect(env.latestOptions().extraArgs).toEqual({
        "replay-user-messages": null,
      });
      expect(env.latestOptions().env?.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBe("0");
      expect(env.latestOptions().env).toMatchObject({
        CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
        CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
      });
      expect(env.latestOptions().settings).toMatchObject({
        switchModelsOnFlag: false,
        env: {
          CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
          CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
        },
      });
      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "setting turned off",
      );
      await turn2;
      expect(env.session.notifications("session/replaced")).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            contextLost: false,
            providerThreadId: threadId,
            threadId,
          }),
        }),
      );
      await env.stop(threadId);
    },
  );

  it.each(["turn/start", "turn/steer"] as const)(
    "refreshes permissions before %s and preserves the conversation",
    async (method) => {
      const threadId = `thread-permissions-${method}`;

      const opts = (full: boolean, roots = ["/tmp/shared-worktree"]) =>
        claudeOptions(full ? "full" : "auto-ask", {
          providerOptions: {
            workflowsEnabled: false,
            sandboxEnabled: true,
            additionalWorkspaceWriteRoots: roots,
          },
        });

      const { providerThreadId } = await env.session.startThread({
        threadId,
        options: opts(false),
        extra: { instructionMode: "append" },
      });

      expect(env.latestOptions().permissionMode).toBe("auto");

      const sendMethod = (text: string, options: ReturnType<typeof opts>) =>
        method === "turn/start"
          ? env.session.startTurn({
              threadId,
              providerThreadId,
              text,
              options,
            })
          : env.session.steerTurn({
              threadId,
              providerThreadId,
              expectedTurnId: "active-turn",
              text,
              options,
            });

      const firstTurn = env.session.startTurn({
        threadId,
        providerThreadId,
        text: "first",
        options: opts(false),
      });

      await readNextPrompt(env.latestCall());
      await firstTurn;

      if (method === "turn/start") {
        env.queries[0]?.emit(createSystemInitMessage(providerThreadId));
        env.queries[0]?.emit(createSuccessfulResultMessage(providerThreadId));
        await env.flushWork();
      }

      const updateRootsTurn = sendMethod(
        "update roots before full",
        opts(false, ["/tmp/other-worktree"]),
      );

      await readNextPrompt(env.latestCall());
      await updateRootsTurn;
      expect(env.queries).toHaveLength(1);

      for (const [step, full] of [
        [3, true],
        [4, false],
        [5, true],
      ] as const) {
        const turnPromise = sendMethod(`permissions ${step}`, opts(full));
        await env.flushWork();
        expect(env.queries).toHaveLength(2);
        expect(env.queries[0]?.close).toHaveBeenCalledTimes(1);
        expect(env.queries[1]?.close).not.toHaveBeenCalled();
        expect(env.queries[1]?.interrupt).not.toHaveBeenCalled();
        expect(env.latestOptions()).toMatchObject({
          resume: providerThreadId,
          allowDangerouslySkipPermissions: true,
        });

        if (step === 3) {
          expect(env.latestOptions().permissionMode).toBe("bypassPermissions");
          expect(env.latestOptions()).not.toHaveProperty("sandbox");
          expect(env.latestOptions().settings).toMatchObject({
            sandbox: { enabled: false },
            permissions: { additionalDirectories: [] },
          });
        } else {
          expect(env.queries[1]?.setPermissionMode).toHaveBeenLastCalledWith(
            full ? "bypassPermissions" : "auto",
          );
          expect(env.queries[1]?.applyFlagSettings).toHaveBeenLastCalledWith({
            sandbox: full
              ? { enabled: false }
              : expect.objectContaining({
                  enabled: true,
                  filesystem: { allowWrite: ["/tmp/shared-worktree"] },
                }),
            permissions: {
              additionalDirectories: full ? [] : ["/tmp/shared-worktree"],
            },
          });
        }

        await expect(readNextPromptText(env.latestCall())).resolves.toBe(
          `permissions ${step}`,
        );
        await turnPromise;

        if (method === "turn/start") {
          env.queries
            .at(-1)
            ?.emit(createSuccessfulResultMessage(providerThreadId));
          await env.flushWork();
        }
      }

      env.queries[1]?.setPermissionMode.mockRejectedValueOnce(
        new Error("permission mode refused"),
      );
      expect(await sendMethod("refused input", opts(false))).toMatchObject({
        error: { message: "permission mode refused" },
      });

      const retryPromise = sendMethod("retry input", opts(false));
      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "retry input",
      );
      await retryPromise;
      expect(env.queries).toHaveLength(2);
      expect(env.queries[1]?.setPermissionMode).toHaveBeenLastCalledWith(
        "auto",
      );
    },
  );

  it("applies sandbox changes live without replacing the Claude process", async () => {
    const threadId = "thread-sandbox-setting";

    const opts = (sandboxEnabled: boolean) =>
      claudeOptions("accept-edits-ask", {
        providerOptions: { workflowsEnabled: false, sandboxEnabled },
      });

    await env.session.startThread({
      threadId,
      options: opts(false),
      extra: { instructionMode: "append" },
    });
    expect(env.latestOptions()).not.toHaveProperty("sandbox");

    const turn1 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "same sandbox setting",
      options: opts(false),
    });

    await readNextPrompt(env.latestCall());
    await turn1;
    expect(env.queries).toHaveLength(1);
    env.queries[0]?.emit(createSuccessfulResultMessage(threadId));
    await env.flushWork();

    const turn2 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "sandbox turned on",
      options: opts(true),
    });

    await env.flushWork();
    expect(env.queries).toHaveLength(1);
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
    expect(env.queries[0]?.applyFlagSettings).toHaveBeenLastCalledWith({
      sandbox: expect.objectContaining({
        enabled: true,
        autoAllowBashIfSandboxed: true,
      }),
      permissions: { additionalDirectories: [] },
    });
    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "sandbox turned on",
    );
    await turn2;
    expect(env.session.notifications("session/replaced")).toHaveLength(0);
    await env.stop(threadId);
  });

  it("accepts a turn with the configured model without confirming it again", async () => {
    const threadId = "thread-unchanged-model";

    const options = claudeOptions("accept-edits-ask", {
      model: "claude-haiku-4-5",
    });

    await env.session.startThread({
      threadId,
      options,
      extra: { instructionMode: "append" },
    });

    const query = env.queries[0];
    expect(env.latestOptions().model).toBe("claude-haiku-4-5");
    query?.setModel.mockRejectedValue(
      Object.assign(new Error("Authentication failed"), {
        errorClass: "control_request_failed",
      }),
    );

    const prompt = env.latestCall().prompt[Symbol.asyncIterator]().next();

    const response = await env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "/clear",
      options,
    });

    expect(response.error).toBeUndefined();
    expect(query?.setModel).not.toHaveBeenCalled();
    await expect(prompt).resolves.toMatchObject({
      done: false,
      value: { message: { content: "/clear" } },
    });
    await env.stop(threadId);
  });

  it.each([
    [
      { errorClass: "control_request_failed" },
      "claude_model_confirmation_rejected",
    ],
    [{ code: "ETIMEDOUT" }, "claude_model_confirmation_timeout"],
    [{ code: "EPIPE" }, "claude_model_confirmation_transport"],
    [
      { message: "Query closed before response received" },
      "claude_model_confirmation_transport",
    ],
    [{ code: "private-code-marker" }, "claude_model_confirmation_unknown"],
  ])(
    "preserves bounded Claude model confirmation diagnostics for %j",
    async (fields, providerCode) => {
      const threadId = "thread-model-confirmation";

      const options = claudeOptions("accept-edits-ask", {
        model: "claude-haiku-4-5",
      });

      const started = await env.session.startThread({
        threadId,
        options,
        extra: { instructionMode: "append" },
      });

      expect(started.response.error).toBeUndefined();

      const changedOptions = claudeOptions("accept-edits-ask", {
        model: "claude-opus-4-8",
      });

      env.queries[0]?.setModel.mockRejectedValueOnce(
        Object.assign(new Error("private-message-marker ETIMEDOUT"), fields),
      );

      const rejected = await env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "Switch models",
        options: changedOptions,
      });

      expect(rejected.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR);
      expect(rejected.error?.data).toEqual({
        errorInfo: {
          category: "unknown",
          providerCode,
          httpStatusCode: null,
        },
      });
      expect(env.session.assembledEvents()).not.toContainEqual(
        expect.objectContaining({ type: "turn/input/accepted" }),
      );

      const retryPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "Switch models",
        clientRequestId: "creq_bcdefghjkm",
        options: changedOptions,
      });

      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "Switch models",
      );
      expect((await retryPromise).error).toBeUndefined();
      expect(env.session.assembledEvents()).toContainEqual(
        expect.objectContaining({
          type: "turn/input/accepted",
          clientRequestId: "creq_bcdefghjkm",
        }),
      );
      expect(queryMock).toHaveBeenCalledOnce();
      expect(env.queries[0]?.setModel.mock.calls).toEqual([
        ["claude-opus-4-8"],
        ["claude-opus-4-8"],
      ]);
    },
  );

  it("restores an explicitly requested model after a native model switch", async () => {
    const threadId = "thread-native-model-switch";
    const model = "claude-haiku-4-5";
    const options = claudeOptions("accept-edits-ask", { model });

    const { providerThreadId } = await env.session.startThread({
      threadId,
      options,
      extra: { instructionMode: "append" },
    });

    const query = env.queries[0];

    if (!query) throw new Error("Expected live Claude query");

    const startTurn = (text: string) =>
      env.session.startTurn({ threadId, providerThreadId, text, options });

    const nativeSwitch = "/model claude-sonnet-4-6";
    const nativeTurn = startTurn(nativeSwitch);
    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      nativeSwitch,
    );
    expect((await nativeTurn).error).toBeUndefined();
    expect(query.setModel).not.toHaveBeenCalled();

    await invokeBridgeHooks(env.latestOptions().hooks?.PostModelSwitch, {
      hook_event_name: "PostModelSwitch",
      session_id: providerThreadId,
      transcript_path: "/tmp/transcript.jsonl",
      cwd: "/tmp/worktree",
      from_model: model,
      to_model: "claude-sonnet-4-6",
      requested_model: "claude-sonnet-4-6",
      source: "command",
      context_tokens: 0,
      prompt_cache_warm: false,
      cache_ttl: "5m",
      estimated_cache_write_usd: 0,
      pricing: "catalog",
    });
    query.emit(createSuccessfulResultMessage(providerThreadId));
    await env.flushWork();

    const restoredTurn = startTurn("Use Haiku again");
    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "Use Haiku again",
    );
    expect((await restoredTurn).error).toBeUndefined();
    expect(query.setModel.mock.calls).toEqual([[model]]);
    query.emit(createSuccessfulResultMessage(providerThreadId));
    await env.flushWork();

    const repeatTurn = startTurn("/clear");
    await expect(readNextPromptText(env.latestCall())).resolves.toBe("/clear");
    expect((await repeatTurn).error).toBeUndefined();
    expect(query.setModel.mock.calls).toEqual([[model]]);
    await env.stop(threadId);
  });

  it("applies live settings and restores the requested model after model fallback", async () => {
    const threadId = "thread-live-settings";
    await env.session.startThread({
      threadId,
      options: claudeOptions("accept-edits-ask", {
        model: "claude-haiku-4-5",
        reasoningLevel: "low",
        providerOptions: {
          allowModelFallback: true,
          workflowsEnabled: false,
          memoryEnabled: true,
          providerSubagentsEnabled: true,
        },
      }),
      extra: { instructionMode: "append" },
    });

    const query = env.queries[0];
    const call = env.latestCall();
    const hooks = call.options.hooks;

    if (!query || !hooks) {
      throw new Error("Expected live Claude query and hooks");
    }

    for (const serviceTier of ["fast", "default"] as const) {
      const res = await env.session.request("thread/speed/set", {
        threadId,
        providerThreadId: threadId,
        serviceTier,
      });

      expect(res.error).toBeUndefined();
      expect(query.applyFlagSettings).toHaveBeenLastCalledWith(
        expect.objectContaining({ fastMode: serviceTier === "fast" }),
      );
    }

    expect(query.close).not.toHaveBeenCalled();
    expect(env.queries).toHaveLength(1);

    const turn1 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "Use the new live settings",
      options: claudeOptions("accept-edits-ask", {
        model: "claude-opus-5[1m]",
        reasoningLevel: "max",
        serviceTier: "fast",
        providerOptions: {
          allowModelFallback: true,
          workflowsEnabled: true,
          memoryEnabled: false,
          providerSubagentsEnabled: true,
        },
      }),
    });

    await readNextPrompt(call);
    await turn1;

    expect(env.queries).toHaveLength(1);
    expect(query.close).not.toHaveBeenCalled();
    expect(query.setModel).toHaveBeenCalledWith("claude-opus-5[1m]");
    expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
      autoMemoryEnabled: false,
      enableWorkflows: true,
      effortLevel: "max",
      ultracode: false,
      fastMode: true,
    });

    const workflowHookInput = (toolUseId: string) => ({
      hook_event_name: "PreToolUse" as const,
      tool_name: "Workflow",
      tool_input: {},
      tool_use_id: toolUseId,
      session_id: "session-1",
      transcript_path: "/tmp/transcript.jsonl",
      cwd: "/tmp/worktree",
    });

    expect(
      await invokeBridgeHooks(
        hooks.PreToolUse,
        workflowHookInput("tool-enabled-workflow"),
        "tool-enabled-workflow",
      ),
    ).not.toContainEqual(
      expect.objectContaining({
        hookSpecificOutput: expect.objectContaining({
          permissionDecision: "deny",
        }),
      }),
    );

    query.emit({
      type: "system",
      subtype: "model_refusal_fallback",
      trigger: "refusal",
      direction: "retry",
      scope: "session",
      original_model: "claude-opus-5[1m]",
      fallback_model: "claude-opus-4-8",
      request_id: null,
      content: "Switched to Opus 4.8.",
      uuid: "00000000-0000-4000-8000-000000000002",
      session_id: threadId,
    });
    query.emit(createSuccessfulResultMessage(threadId));
    await env.flushWork();
    query.setModel.mockClear();

    const turn2 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "Flip the live feature settings",
      options: claudeOptions("accept-edits-ask", {
        model: "claude-opus-5[1m]",
        reasoningLevel: "xhigh",
        serviceTier: "default",
        providerOptions: {
          allowModelFallback: true,
          workflowsEnabled: false,
          memoryEnabled: true,
          providerSubagentsEnabled: true,
        },
      }),
    });

    await readNextPrompt(call);
    await turn2;

    expect(env.queries).toHaveLength(1);
    expect(query.setModel).toHaveBeenCalledOnce();
    expect(query.setModel).toHaveBeenCalledWith("claude-opus-5[1m]");
    expect(query.applyFlagSettings).toHaveBeenLastCalledWith({
      autoMemoryEnabled: true,
      enableWorkflows: false,
      effortLevel: "xhigh",
      ultracode: false,
      fastMode: false,
    });
    expect(
      await invokeBridgeHooks(
        hooks.PreToolUse,
        workflowHookInput("tool-disabled-workflow"),
        "tool-disabled-workflow",
      ),
    ).toContainEqual(
      expect.objectContaining({
        hookSpecificOutput: expect.objectContaining({
          permissionDecision: "deny",
        }),
      }),
    );
    await env.stop(threadId);
  });

  it.each([false, true])(
    "updates subagent tools across turns while preserving the conversation (initially enabled: %s)",
    async (initiallyEnabled) => {
      const opts = (providerSubagentsEnabled: boolean) =>
        claudeOptions("accept-edits-ask", {
          providerOptions: { providerSubagentsEnabled },
        });

      const expectedTools = (enabled: boolean) =>
        enabled ? undefined : ["Agent", "Task", "ListAgents"];

      const threadId = "thread-subagents-disabled";
      const providerThreadId = "claude-subagent-conversation";
      await env.session.startThread({
        threadId,
        options: opts(initiallyEnabled),
        extra: { instructionMode: "append" },
      });
      expect(env.latestOptions().disallowedTools).toEqual(
        expectedTools(initiallyEnabled),
      );

      for (const [index, enabled] of [
        initiallyEnabled,
        !initiallyEnabled,
        initiallyEnabled,
      ].entries()) {
        const turnPromise = env.session.startTurn({
          threadId,
          providerThreadId,
          text: "Continue with the current subagent setting",
          options: opts(enabled),
        });

        await vi.waitFor(() => expect(env.queries).toHaveLength(index + 1));
        await readNextPrompt(env.latestCall());
        await turnPromise;
        expect(env.latestOptions().disallowedTools).toEqual(
          expectedTools(enabled),
        );

        if (index > 0) {
          expect(env.queries[index - 1]?.close).toHaveBeenCalled();
          expect(env.latestOptions().resume).toBe(providerThreadId);
        } else {
          expect(env.queries[0]?.close).not.toHaveBeenCalled();
        }

        const hookEnabled = index === 0 ? !enabled : enabled;

        if (index === 0) {
          const steerPromise = env.session.steerTurn({
            threadId,
            providerThreadId,
            expectedTurnId: "active-turn",
            text: "Change subagents during this turn",
            options: opts(hookEnabled),
          });

          await readNextPrompt(env.latestCall());
          await steerPromise;
          expect(env.queries).toHaveLength(1);
          expect(env.queries[0]?.close).not.toHaveBeenCalled();
        }

        const hooks = env.latestOptions().hooks;

        if (!hooks) throw new Error("Expected tracking hooks");

        for (const toolName of ["Agent", "Task", "ListAgents"]) {
          const outputs = await invokeBridgeHooks(
            hooks.PreToolUse,
            {
              hook_event_name: "PreToolUse",
              tool_name: toolName,
              tool_input: {},
              tool_use_id: "subagent-probe",
              session_id: providerThreadId,
              transcript_path: "/tmp/transcript.jsonl",
              cwd: "/tmp/worktree",
            },
            "subagent-probe",
          );

          const denial = expect.objectContaining({
            hookSpecificOutput: expect.objectContaining({
              permissionDecision: "deny",
            }),
          });

          if (hookEnabled) expect(outputs).not.toContainEqual(denial);
          else expect(outputs).toContainEqual(denial);
        }

        env.queries[index]?.emit(createSystemInitMessage(providerThreadId));
        env.queries[index]?.emit(
          createSuccessfulResultMessage(providerThreadId),
        );
        await env.flushWork();
      }
    },
  );

  it("keeps background subagents on their parent tool escalation when canUseTool omits agent metadata", async () => {
    const threadId = "thread-background-escalation";
    await env.session.startThread({
      threadId,
      options: claudeOptions("accept-edits-deny"),
      extra: { instructionMode: "append" },
    });

    const call = env.latestCall();

    if (!call.options.hooks) {
      throw new Error("Expected Claude SDK hooks");
    }

    const runBackgroundParent = async (
      text: string,
      preset: "accept-edits-deny" | "accept-edits-ask",
      toolUseId: string,
    ) => {
      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text,
        options: claudeOptions(preset),
      });

      const prompt = await readNextPrompt(call);
      await turnPromise;

      if (!prompt.uuid) throw new Error("Expected prompt UUID");

      env.queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { prompt: text },
          toolName: "Agent",
          toolUseId,
        }),
      );
      await env.flushWork();
    };

    await runBackgroundParent(
      "Start denied background work",
      "accept-edits-deny",
      "tool-agent-deny",
    );
    await runBackgroundParent(
      "Start interactive background work",
      "accept-edits-ask",
      "tool-agent-ask",
    );

    env.queries[0]?.emit(
      createAssistantToolUseMessage({
        parentToolUseId: "tool-agent-deny",
        toolInput: { command: "echo hi", dangerouslyDisableSandbox: true },
        toolName: "Bash",
        toolUseId: "tool-background-deny",
      }),
    );
    await expect(
      env.canUseTool()(
        "Bash",
        { command: "echo hi", dangerouslyDisableSandbox: true },
        {
          decisionReason: "dangerouslyDisableSandbox",
          requestId: "control-request",
          signal: new AbortController().signal,
          toolUseID: "tool-background-deny",
        },
      ),
    ).resolves.toMatchObject({ behavior: "deny" });

    const returnTurn = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "Return to denied work",
      options: claudeOptions("accept-edits-deny"),
    });

    const latestPrompt = await readNextPrompt(call);
    await returnTurn;

    if (!latestPrompt.uuid) throw new Error("Expected latest prompt UUID");

    const askToolUseId = "tool-background-ask";
    env.queries[0]?.emit(
      createAssistantToolUseMessage({
        parentToolUseId: "tool-agent-ask",
        toolInput: { command: "echo hi", dangerouslyDisableSandbox: true },
        toolName: "Bash",
        toolUseId: askToolUseId,
      }),
    );

    const askPromise = env.canUseTool()(
      "Bash",
      { command: "echo hi", dangerouslyDisableSandbox: true },
      {
        decisionReason: "dangerouslyDisableSandbox",
        requestId: "control-request",
        signal: new AbortController().signal,
        toolUseID: askToolUseId,
      },
    );

    const req = await env.waitForBridgeRequest(
      (m) =>
        isApprovalInteraction(m) &&
        isRecord(m.params) &&
        isRecord(m.params.payload) &&
        isRecord(m.params.payload.subject) &&
        m.params.payload.subject.itemId === askToolUseId,
    );

    expect(req.params).toMatchObject({
      threadId,
      payload: {
        kind: "approval",
        subject: expect.objectContaining({ itemId: askToolUseId }),
      },
    });
    env.respond(req.id, { decision: "deny", grantedPermissions: null });
    await expect(askPromise).resolves.toMatchObject({
      behavior: "deny",
      toolUseID: askToolUseId,
    });
    await env.stop(threadId);
  });

  it("replaces a live thread/resume session when the provider thread differs", async () => {
    const threadId = "thread-resume-different-provider";
    await env.session.resumeThread({
      threadId,
      providerThreadId: "provider-thread-original",
      extra: { instructionMode: "append" },
    });

    const replacement = await env.session.resumeThread({
      threadId,
      providerThreadId: "provider-thread-replacement",
      extra: { instructionMode: "append" },
    });

    expect(getProviderThreadId(replacement)).toBe(
      "provider-thread-replacement",
    );
    expect(env.queries).toHaveLength(2);
    expect(env.queries[0]?.close).toHaveBeenCalledTimes(1);
    expect(env.latestOptions()).toMatchObject({
      resume: "provider-thread-replacement",
    });
    await env.stop(threadId);
  });

  it("refuses a thread/resume with no provider thread id", async () => {
    const res = await env.session.request("thread/resume", {
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        permissionMode: "accept-edits",
        permissionScope: "workspace",
        approvalReviewer: "user",
        permissionEscalation: "ask",
        providerOptions: {},
      },
      providerThreadId: null,
      threadId: "thread-resume-no-provider",
    });

    expect(res).toMatchObject({
      error: {
        code: -32602,
        message: expect.stringContaining("providerThreadId"),
      },
    });
  });

  it("replaces a stream-ended same-provider thread/resume session", async () => {
    const threadId = "thread-resume-stream-ended";
    const providerThreadId = "provider-thread-stream-ended";
    await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });
    env.queries[0]?.finish();
    await env.flushWork();

    const replacement = await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });

    expect(getProviderThreadId(replacement)).toBe(providerThreadId);
    expect(env.queries).toHaveLength(2);
    expect(env.latestOptions()).toMatchObject({ resume: providerThreadId });
    await env.stop(threadId);
  });

  it("waits for a closing same-provider thread/resume session before replacing it", async () => {
    const threadId = "thread-resume-closing";
    const providerThreadId = "provider-thread-closing";
    await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });

    let resumeSettled = false;
    const stopPromise = env.session.stopThread(threadId, threadId, "interrupt");
    await env.flushWork();

    const resumePromise = env.session
      .resumeThread({
        threadId,
        providerThreadId,
        extra: { instructionMode: "append" },
      })
      .then((res) => {
        resumeSettled = true;

        return res;
      });

    await env.flushWork();
    expect(resumeSettled).toBe(false);
    expect(env.queries).toHaveLength(1);

    env.queries[0]?.finish();
    await stopPromise;
    const resumeResponse = await resumePromise;

    expect(getProviderThreadId(resumeResponse)).toBe(providerThreadId);
    expect(env.queries).toHaveLength(2);
    expect(env.latestOptions()).toMatchObject({ resume: providerThreadId });
    await env.stop(threadId);
  });

  it("resumes a Claude session when follow-up arrives after an SDK stream error", async () => {
    const threadId = "thread-sdk-error-follow-up";
    const inputText = "Continue after the provider error";

    const { providerThreadId } = await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    env.queries[0]?.fail(new Error("Claude SDK exploded"));
    await env.flushWork();
    expect(
      env.session.messages.some(
        (m) =>
          m.method === "error" &&
          isRecord(m.params) &&
          m.params.threadId === threadId &&
          m.params.message === "Claude SDK exploded",
      ),
    ).toBe(true);

    const turnPromise = env.session.startTurn({
      threadId,
      providerThreadId,
      text: inputText,
    });

    await env.flushWork();
    expect(env.queries).toHaveLength(2);
    expect(env.latestOptions()).toMatchObject({ resume: providerThreadId });
    await expect(readNextPromptText(env.latestCall())).resolves.toBe(inputText);
    await turnPromise;
    await env.stop(threadId);
  });

  it("restarts a Claude session before the next turn after an authentication failure", async () => {
    const threadId = "thread-authentication-failure";
    const providerThreadId = "provider-thread-authentication-failure";
    await env.session.resumeThread({
      threadId,
      providerThreadId,
      extra: { instructionMode: "append" },
    });

    const firstTurn = env.session.startTurn({
      threadId,
      providerThreadId,
      text: "before reauthentication",
    });

    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "before reauthentication",
    );
    await firstTurn;

    env.queries[0]?.emit(createAuthenticationErrorMessage(providerThreadId));
    env.queries[0]?.emit(
      createErrorResultMessage(
        providerThreadId,
        [
          "Failed to authenticate: OAuth session expired and could not be refreshed",
        ],
        "00000000-0000-4000-8000-000000000003",
      ),
    );
    await env.flushWork();

    expect(
      env.session
        .assembledEvents()
        .filter((e) => e.type === "turn/completed" && e.status === "failed"),
    ).toHaveLength(1);
    expect(env.queries).toHaveLength(1);
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
    expect(
      env.session.notifications("provider/recovery").map((m) => m.params),
    ).toEqual([
      {
        threadId,
        kind: "authRequired",
        message: expect.stringContaining("authenticate"),
        retryable: false,
      },
    ]);

    const secondTurn = env.session.startTurn({
      threadId,
      providerThreadId,
      text: "after reauthentication",
    });

    await env.flushWork();
    expect(env.queries).toHaveLength(2);
    expect(env.queries[0]?.close).toHaveBeenCalledOnce();
    expect(env.latestOptions()).toMatchObject({ resume: providerThreadId });
    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "after reauthentication",
    );
    await secondTurn;
    await env.stop(threadId, providerThreadId);
  });

  it("does not resume an ended Claude session for invalid follow-up input", async () => {
    const threadId = "thread-sdk-error-invalid-follow-up";

    const { providerThreadId } = await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    env.queries[0]?.fail(new Error("Claude SDK exploded"));
    await env.flushWork();

    const response = await env.session.startTurn({
      threadId,
      providerThreadId,
      text: "",
    });

    expect(response).toMatchObject({
      error: { code: -32602, message: "Missing input text" },
    });
    expect(env.queries).toHaveLength(1);
    await env.stop(threadId);
  });

  it("forwards stale Claude resume errors without starting a fresh session", async () => {
    const threadId = "thread-stale-resume-error";
    const staleId = "stale-provider-thread";

    const resumeResponse = await env.session.resumeThread({
      threadId,
      providerThreadId: staleId,
      extra: { instructionMode: "append" },
    });

    expect(getProviderThreadId(resumeResponse)).toBe(staleId);
    expect(env.latestOptions()).toMatchObject({ resume: staleId });

    const turnPromise = env.session.startTurn({
      threadId,
      providerThreadId: staleId,
      text: "Reply READY",
    });

    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "Reply READY",
    );
    await turnPromise;

    env.queries[0]?.emit(
      createErrorResultMessage(staleId, [
        `No conversation found with session ID: ${staleId}`,
      ]),
    );
    await env.flushWork();

    expect(env.queries).toHaveLength(1);
    expect(
      env.session
        .assembledEvents()
        .filter((e) => e.type === "turn/completed" && e.status === "failed"),
    ).toHaveLength(1);
    expect(env.session.messages.some((m) => m.method === "error")).toBe(false);
    await env.stop(threadId);
  });

  it("holds thread stop open until the Claude SDK stream closes", async () => {
    const threadId = "thread-stop-waits";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    let stopSettled = false;

    const stopPromise = env.session
      .stopThread(threadId, threadId, "interrupt")
      .then((res) => {
        stopSettled = true;

        return res;
      });

    await env.flushWork();
    expect(stopSettled).toBe(false);
    expect(env.queries).toHaveLength(1);
    expect(env.queries[0]?.close).not.toHaveBeenCalled();

    env.queries[0]?.finish();
    await expect(stopPromise).resolves.toMatchObject({ result: { ok: true } });
    expect(env.queries[0]?.close).not.toHaveBeenCalled();
  });

  it("waits for an in-flight close before replacing the same thread", async () => {
    const threadId = "thread-overlap";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    let stopSettled = false;
    let startSettled = false;

    const stopPromise = env.session
      .stopThread(threadId, threadId, "interrupt")
      .then((res) => {
        stopSettled = true;

        return res;
      });

    await env.flushWork();

    const startPromise = env.session
      .startThread({ threadId, extra: { instructionMode: "append" } })
      .then((res) => {
        startSettled = true;

        return res;
      });

    await env.flushWork();

    expect(stopSettled).toBe(false);
    expect(startSettled).toBe(false);
    expect(env.queries).toHaveLength(1);

    env.queries[0]?.finish();
    await expect(stopPromise).resolves.toMatchObject({ result: { ok: true } });
    await expect(startPromise).resolves.toMatchObject({ threadId });
    expect(env.queries).toHaveLength(2);
    await env.stop(threadId);
  });

  it.each([
    { method: "turn/start", name: "turn start" },
    { method: "turn/steer", name: "turn steer" },
  ] as const)(
    "opens $name when the SDK consumes input before producing output",
    async (testCase) => {
      const threadId = `thread-${testCase.method.replace("/", "-")}-consumed`;
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      let settled = false;

      const promise = (
        testCase.method === "turn/start"
          ? env.session.startTurn({
              threadId,
              providerThreadId: threadId,
              text: "Please account for the restart",
              clientRequestId: "creq_abcdefghjk",
            })
          : env.session.steerTurn({
              threadId,
              providerThreadId: threadId,
              expectedTurnId: "turn-1",
              text: "Please account for the restart",
              clientRequestId: "creq_abcdefghjk",
            })
      ).then((res) => {
        settled = true;

        return res;
      });

      await env.flushWork();

      expect(settled).toBe(false);
      expect(
        env.session.assembledEvents().some((e) => e.type === "turn/started"),
      ).toBe(false);
      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "Please account for the restart",
      );
      await expect(promise).resolves.toMatchObject({ result: { threadId } });

      const events = env.session.assembledEvents();
      const started = events.find((e) => e.type === "turn/started");
      expect(started).toBeDefined();
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "turn/input/accepted",
          clientRequestId: "creq_abcdefghjk",
          scope: started?.scope,
        }),
      );

      if (testCase.method === "turn/start") {
        if (started?.scope.kind !== "turn") {
          throw new Error("Missing active turn");
        }

        const steerPromise = env.session.steerTurn({
          threadId,
          providerThreadId: threadId,
          expectedTurnId: started.scope.turnId,
          text: "Use the corrected approach",
          clientRequestId: "creq_abcdefghjm",
        });

        await expect(readNextPromptText(env.latestCall())).resolves.toBe(
          "Use the corrected approach",
        );
        await steerPromise;

        const steered = env.session.assembledEvents();
        expect(steered.filter((e) => e.type === "turn/started")).toHaveLength(
          1,
        );
        expect(steered).toContainEqual(
          expect.objectContaining({
            type: "turn/input/accepted",
            clientRequestId: "creq_abcdefghjm",
            scope: steered.find((e) => e.type === "turn/started")?.scope,
          }),
        );
      }

      await env.stop(threadId);

      const stopped = env.session.assembledEvents();
      expect(stopped).toContainEqual(
        expect.objectContaining({
          type: "turn/completed",
          status: "interrupted",
          scope: stopped.find((e) => e.type === "turn/started")?.scope,
        }),
      );
    },
  );

  it.each([
    { method: "turn/start", name: "turn start" },
    { method: "turn/steer", name: "turn steer" },
  ] as const)(
    "keeps the prior escalation when a rejected $name cannot push input",
    async (testCase) => {
      const threadId = `thread-rejected-${testCase.name.replaceAll(" ", "-")}`;
      await env.session.startThread({
        threadId,
        options: claudeOptions("auto-deny"),
        extra: { instructionMode: "append" },
      });
      await env.latestCall().prompt[Symbol.asyncIterator]().return?.();

      const rejected = await (testCase.method === "turn/start"
        ? env.session.startTurn({
            threadId,
            providerThreadId: threadId,
            text: "loosen permissions",
            options: claudeOptions("auto-ask"),
          })
        : env.session.steerTurn({
            threadId,
            providerThreadId: threadId,
            expectedTurnId: "turn-1",
            text: "loosen permissions",
            options: claudeOptions("auto-ask"),
          }));

      expect(rejected).toMatchObject({ error: { code: -32000 } });
      await expect(
        env.canUseTool()(
          "Bash",
          { command: "echo hi", dangerouslyDisableSandbox: true },
          {
            decisionReason: "dangerouslyDisableSandbox",
            requestId: "control-request",
            signal: new AbortController().signal,
            toolUseID: `tool-rejected-${testCase.method}`,
          },
        ),
      ).resolves.toMatchObject({ behavior: "deny" });
      await env.stop(threadId);
    },
  );
});
