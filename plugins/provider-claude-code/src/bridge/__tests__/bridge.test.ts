import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_JSON_RPC_ERRORS,
  type JsonValue,
  type RuntimePermissionScope,
} from "@omnyo/plugin-sdk/provider-bridge";
import type { ThreadEvent } from "@omnyo/plugin-sdk/provider-bridge/testing";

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

import { experimental_providerBridge, handleLine } from "../bridge.js";
import { buildSessionOptions } from "../session-options.js";
import { type ClaudePermissionMode } from "../../interactive-contract.js";
import { listClaudeCodeBridgeModels } from "../model-list.js";
import {
  CLAUDE_EXECUTABLE_NAME,
  claudeOptions,
  createAssistantToolUseMessage,
  createClaudeBridgeTestEnv,
  createControlledClaudeQuery,
  createResultUsage,
  createSuccessfulResultMessage,
  createSystemInitMessage,
  createTempClaudeExecutable,
  defaultModelsResponse,
  defaultSessionInput,
  getProviderThreadId,
  readNextPrompt,
  readNextPromptText,
  skillMention,
  type ControlledClaudeQuery,
} from "./bridge-test-harness.js";

const tempDirs: string[] = [];

describe("bridge", () => {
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
    vi.unstubAllEnvs();
    env.cleanup();

    for (const tempDir of tempDirs.splice(0)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    [200_000, false],
    [1_000_000, false],
    [200_000, true],
    [1_000_000, true],
  ])(
    "uses the reported %i capacity from initialization through assistant messages and compaction (delayed: %s)",
    async (capacity, delayed) => {
      const contextReads = vi.fn().mockResolvedValue({
        categories: [{ name: "Provider category", tokens: 450 }],
        totalTokens: 450,
        rawMaxTokens: capacity,
        model: "claude-test",
        isAutoCompactEnabled: false,
      });

      contextQueryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        query.getContextUsage = contextReads;

        return query;
      });
      let resolveReport!: (report: unknown) => void;

      const pending = new Promise<unknown>((resolve) => {
        resolveReport = resolve;
      });

      const threadId = "thread-context-snapshot";
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "hello",
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;

      if (delayed) contextReads.mockReturnValueOnce(pending);
      env.queries[0].emit(createSystemInitMessage(threadId, "2.1.285"));

      if (delayed) {
        await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(1));
        env.queries[0].emit(
          createAssistantToolUseMessage({
            parentToolUseId: null,
            toolInput: { command: "pwd" },
            toolName: "Bash",
            toolUseId: "before-capacity",
          }),
        );
        await vi.waitFor(() => {
          expect(
            env.session
              .assembledEvents()
              .filter((e) => e.type === "thread/contextWindowUsage/updated")
              .at(-1)?.contextWindowUsage.usedTokens,
          ).toBe(0);
        });
        resolveReport({
          categories: [{ name: "Provider category", tokens: 450 }],
          totalTokens: 450,
          rawMaxTokens: capacity,
          model: "claude-opus-5-5",
          isAutoCompactEnabled: false,
        });
      }

      await vi.waitFor(() => {
        const events = env.session.assembledEvents();

        if (delayed) {
          const usage = events
            .filter((e) => e.type === "thread/contextWindowUsage/updated")
            .at(-1)?.contextWindowUsage;

          expect(usage?.modelContextWindow).toBe(capacity);
          expect(usage?.usedTokens).not.toBe(450);
          expect(usage?.snapshot).toBeUndefined();

          return;
        }

        const snapshots = events.filter(
          (e) =>
            e.type === "thread/contextWindowUsage/updated" &&
            e.contextWindowUsage.snapshot,
        );

        expect(snapshots).toMatchObject([
          {
            contextWindowUsage: {
              usedTokens: 450,
              modelContextWindow: capacity,
              estimated: true,
              snapshot: {
                providerSessionId: threadId,
                providerTurnId: null,
                usedTokens: 450,
                categories: [
                  {
                    label: "Provider category",
                    kind: "used",
                    tokens: 450,
                    entries: [],
                  },
                ],
              },
            },
          },
        ]);
      });
      expect(contextReads).toHaveBeenCalledTimes(1);
      env.queries[0].emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "context-usage",
        }),
      );
      await vi.waitFor(() => {
        const usage = env.session
          .assembledEvents()
          .filter((e) => e.type === "thread/contextWindowUsage/updated")
          .at(-1)?.contextWindowUsage;

        expect(usage).toMatchObject({ modelContextWindow: capacity });
        expect(usage?.snapshot).toBeUndefined();
      });
      env.queries[0].emit(createSuccessfulResultMessage(threadId));
      await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));
      contextReads.mockResolvedValue(null);
      env.queries[0].emit({
        type: "system",
        subtype: "compact_boundary",
        uuid: "00000000-0000-4000-8000-000000000001",
        session_id: threadId,
        compact_metadata: {
          trigger: "manual",
          pre_tokens: 450,
          post_tokens: 100,
        },
      });
      await vi.waitFor(() => {
        const usageEvents = env.session
          .assembledEvents()
          .filter((e) => e.type === "thread/contextWindowUsage/updated");

        expect(usageEvents.at(-1)?.contextWindowUsage).toEqual({
          usedTokens: null,
          modelContextWindow: null,
          estimated: true,
        });
        expect(contextReads).toHaveBeenCalledTimes(3);
      });
      await env.stop(threadId);
    },
  );

  it("keeps prompts on the live session while automatic context reporting is blocked", async () => {
    const live = createControlledClaudeQuery();
    const reports: ControlledClaudeQuery[] = [];
    queryMock.mockReturnValue(live);
    contextQueryMock.mockImplementation(() => {
      const report = createControlledClaudeQuery();
      report.getContextUsage.mockReturnValue(new Promise(() => {}));
      reports.push(report);

      return report;
    });
    const threadId = "thread-isolated-context";

    await env.session.startThread({
      threadId,
      extra: {
        instructionMode: "append",
        dynamicTools: [
          {
            name: "probe_tool",
            description: "Probe tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      },
    });

    const turn1 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "first",
    });

    await readNextPrompt(env.latestCall());
    await turn1;
    live.emit(createSystemInitMessage(threadId));
    live.emit(createSuccessfulResultMessage(threadId));
    await env.flushWork();
    expect(reports).toHaveLength(2);
    expect(reports[0].close).toHaveBeenCalledOnce();
    expect(reports[1].getContextUsage).toHaveBeenCalledOnce();

    const reportOptions = contextQueryMock.mock.calls[1][0].options;
    expect(reportOptions).toMatchObject({
      resume: threadId,
      forkSession: true,
      persistSession: false,
      settings: { disableAllHooks: true },
    });
    expect(reportOptions.hooks).toBeUndefined();
    expect(reportOptions.mcpServers["omnyo-bridge"].instance).not.toBe(
      env.latestOptions().mcpServers?.["omnyo-bridge"].instance,
    );

    const turn2 = env.session.startTurn({
      threadId,
      providerThreadId: threadId,
      text: "continue while report is blocked",
    });

    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "continue while report is blocked",
    );
    await turn2;
    expect(live.getContextUsage).not.toHaveBeenCalled();
    expect(live.close).not.toHaveBeenCalled();
    expect(queryMock).toHaveBeenCalledOnce();

    live.emit(createSuccessfulResultMessage(threadId));
    await env.flushWork();
    expect(reports[1].close).toHaveBeenCalledOnce();
    expect(reports).toHaveLength(3);
    expect(
      env.session.assembledEvents().filter((e) => e.type === "turn/completed"),
    ).toHaveLength(2);

    const stopPromise = env.session.stopThread(threadId, threadId, "interrupt");

    await env.flushWork();
    live.finish();
    await stopPromise;
    expect(
      reports.every((report) => report.close.mock.calls.length === 1),
    ).toBe(true);
  });

  it("answers model/list with the missing-executable code when the Claude CLI is absent", async () => {
    queryMock.mockReturnValue({
      initializationResult: vi
        .fn()
        .mockRejectedValue(
          new Error("Native CLI binary for darwin-arm64 not found at /tmp/cli"),
        ),
      close: vi.fn(),
    });

    const missing = await env.session.request("model/list", {});
    expect(missing.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.MISSING_EXECUTABLE);
    expect(missing.error?.message).toContain(
      "could not find the Claude Code CLI",
    );

    queryMock.mockReturnValue({
      initializationResult: vi
        .fn()
        .mockRejectedValue(new Error("Claude SDK stream closed")),
      close: vi.fn(),
    });
    const other = await env.session.request("model/list", {});
    expect(other.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR);
    expect(other.error?.message).toBe("Claude SDK stream closed");
  });

  it("lists models with each request's contributed environment", async () => {
    queryMock.mockImplementation(() => ({
      initializationResult: vi.fn().mockResolvedValue({
        models: [
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5",
          },
        ],
      }),
      close: vi.fn(),
    }));

    const pooled = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1/model-list-env-test",
      ANTHROPIC_AUTH_TOKEN: "pool-token",
    };

    expect(
      (await env.session.request("model/list", { envVars: pooled })).error,
    ).toBeUndefined();
    expect(
      (await env.session.request("model/list", { envVars: pooled })).error,
    ).toBeUndefined();
    expect(
      (
        await env.session.request("model/list", {
          envVars: { ...pooled, ANTHROPIC_AUTH_TOKEN: "other-token" },
        })
      ).error,
    ).toBeUndefined();

    const probeEnvs = queryMock.mock.calls.map((call) => call[0]?.options.env);
    expect(probeEnvs).toEqual([
      expect.objectContaining(pooled),
      expect.objectContaining({
        ...pooled,
        ANTHROPIC_AUTH_TOKEN: "other-token",
      }),
    ]);
  });

  it("forks a Claude session through the requested provider checkpoint", async () => {
    const { response } = await env.session.forkThread({
      threadId: "forked-thread-1",
      sourceProviderThreadId: "source-session-1",
      sourceProviderCheckpointId: "assistant-message-42",
      extra: { instructionMode: "append" },
    });

    expect(response).toMatchObject({
      result: { providerThreadId: "forked-session-1", sessionRestorable: true },
    });
    expect(forkSessionMock).toHaveBeenCalledWith("source-session-1", {
      upToMessageId: "assistant-message-42",
    });
    await env.stop("forked-thread-1");
  });

  it("keeps manager sessions on their own custom system prompt", () => {
    const options = buildSessionOptions(
      defaultSessionInput({
        baseInstructions: "You are a manager.",
        instructionMode: "replace",
      }),
      {},
    );

    expect(options.cwd).toBe("/tmp/worktree");
    expect(options.systemPrompt).toEqual({
      type: "custom",
      prompt: "You are a manager.",
      snapshot: true,
    });
  });

  it.each([
    {
      name: "decomposes ultracode into xhigh effort plus the ultracode settings flag",
      overrides: {
        reasoningLevel: "ultracode" as const,
        workflowsEnabled: true,
      },
      expectedEffort: "xhigh",
      expectedSettings: { enableWorkflows: true, ultracode: true },
    },
    {
      name: "enables workflows without the ultracode flag at lower efforts",
      overrides: { reasoningLevel: "high" as const, workflowsEnabled: true },
      expectedEffort: "high",
      expectedSettings: { enableWorkflows: true, ultracode: false },
    },
    {
      name: "passes the memory setting when workflows are not enabled",
      overrides: { reasoningLevel: "xhigh" as const },
      expectedEffort: "xhigh",
      expectedSettings: { autoMemoryEnabled: true, enableWorkflows: false },
    },
    {
      name: "disables Claude auto-memory reads and writes",
      overrides: { baseInstructions: undefined, memoryEnabled: false },
      expectedEffort: undefined,
      expectedSettings: { autoMemoryEnabled: false },
    },
  ])("$name", ({ overrides, expectedEffort, expectedSettings }) => {
    const options = buildSessionOptions(defaultSessionInput(overrides), {});

    if (expectedEffort !== undefined)
      expect(options.effort).toBe(expectedEffort);

    expect(options.settings).toEqual({
      autoMemoryEnabled: true,
      enableWorkflows: false,
      ultracode: false,
      fastMode: false,
      switchModelsOnFlag: false,
      env: {
        CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
        CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
      },
      ...expectedSettings,
    });
  });

  it("sets fast mode only for the fast service tier at session start", () => {
    const options = buildSessionOptions(
      defaultSessionInput({
        baseInstructions: undefined,
        serviceTier: "fast",
        model: "claude-opus-5",
      }),
      {},
    );

    expect(options.settings).toMatchObject({ fastMode: true });
  });

  it("leaves standard sessions on the default Claude tool preset", () => {
    const options = buildSessionOptions(
      defaultSessionInput({ reasoningLevel: "xhigh" }),
      {},
    );

    expect(options.cwd).toBe("/tmp/worktree");
    expect(options.systemPrompt).toEqual({
      type: "preset",
      preset: "claude_code",
      append: "You are a coder.",
      snapshot: true,
    });
    expect(options.effort).toBe("xhigh");
    expect(options.thinking).toEqual({
      type: "adaptive",
      display: "summarized",
    });
  });

  it("allows bypass mode only for full access sessions, including ones starting in plan mode", () => {
    const sessionOptions = (
      permissionMode: ClaudePermissionMode,
      permissionScope: RuntimePermissionScope,
    ) =>
      buildSessionOptions(
        defaultSessionInput({
          baseInstructions: undefined,
          permissionMode,
          permissionScope,
        }),
        {},
      );

    expect(sessionOptions("plan", "full").allowBypassPermissions).toBe(true);
    expect(
      sessionOptions("bypassPermissions", "full").allowBypassPermissions,
    ).toBe(true);
    expect(sessionOptions("plan", "workspace").allowBypassPermissions).toBe(
      false,
    );
    expect(
      sessionOptions("acceptEdits", "workspace").allowBypassPermissions,
    ).toBe(false);
  });

  it("uses a Claude executable discovered from PATH for SDK sessions", () => {
    const { binDir, executablePath } = createTempClaudeExecutable(tempDirs);

    const options = buildSessionOptions(defaultSessionInput(), {
      PATH: binDir,
    });

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("falls back to well-known install locations when PATH discovery fails", () => {
    const homeDir = mkdtempSync(join(tmpdir(), "omnyo-claude-home-"));
    tempDirs.push(homeDir);
    const localBinDir = join(homeDir, ".local", "bin");
    mkdirSync(localBinDir, { recursive: true });
    const executablePath = join(localBinDir, CLAUDE_EXECUTABLE_NAME);
    writeFileSync(executablePath, "#!/bin/sh\nexit 0\n");
    chmodSync(executablePath, 0o755);

    const options = buildSessionOptions(defaultSessionInput(), {
      HOME: homeDir,
      USERPROFILE: homeDir,
      PATH: "/nonexistent-omnyo-test-dir",
    });

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("trims explicit Claude executable overrides before forwarding", () => {
    const { executablePath } = createTempClaudeExecutable(tempDirs);

    const options = buildSessionOptions(defaultSessionInput(), {
      OMNYO_CLAUDE_CODE_EXECUTABLE: `  ${executablePath}  `,
      PATH: "/usr/bin",
    });

    expect(options.pathToClaudeCodeExecutable).toBe(executablePath);
  });

  it("rejects explicit Claude executable overrides that are not executable", () => {
    const binDir = mkdtempSync(join(tmpdir(), "omnyo-claude-path-"));
    tempDirs.push(binDir);
    const executablePath = join(binDir, "claude");

    expect(() =>
      buildSessionOptions(defaultSessionInput(), {
        OMNYO_CLAUDE_CODE_EXECUTABLE: executablePath,
        PATH: "/usr/bin",
      }),
    ).toThrow("OMNYO_CLAUDE_CODE_EXECUTABLE must point to an executable");
  });

  it("configures acceptEdits and auto sessions with the same Claude sandbox", () => {
    const expectedSandbox = {
      enabled: true,
      failIfUnavailable: false,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: true,
      network: { allowLocalBinding: true },
    };

    const acceptEditsOptions = buildSessionOptions(
      defaultSessionInput({ permissionMode: "acceptEdits" }),
      {},
    );

    const autoOptions = buildSessionOptions(
      defaultSessionInput({ permissionMode: "auto" }),
      {},
    );

    expect(acceptEditsOptions.permissionMode).toBe("acceptEdits");
    expect(acceptEditsOptions.sandbox).toEqual(expectedSandbox);
    expect(autoOptions.permissionMode).toBe("auto");
    expect(autoOptions.sandbox).toEqual(expectedSandbox);
  });

  it.each(["sandboxed", "dedicated-user", "vm"])(
    "requires the Claude sandbox on a %s shared host even with Full Access",
    (isolationMode) => {
      const options = buildSessionOptions(
        defaultSessionInput({
          permissionMode: "bypassPermissions",
          permissionScope: "full",
          sandboxEnabled: false,
        }),
        { OMNYO_AGENT_ISOLATION_MODE: isolationMode },
      );

      expect(options.allowBypassPermissions).toBe(true);
      expect(options.sandbox).toMatchObject({
        enabled: true,
        failIfUnavailable: true,
        allowUnsandboxedCommands: false,
      });
    },
  );

  it("keeps personal Full Access unchanged", () => {
    const options = buildSessionOptions(
      defaultSessionInput({
        permissionMode: "bypassPermissions",
        permissionScope: "full",
        sandboxEnabled: false,
      }),
      {},
    );

    expect(options.allowBypassPermissions).toBe(true);
    expect(options.sandbox).toBeUndefined();
  });

  it("cannot erase the bridge process isolation with a session environment override", () => {
    vi.stubEnv("OMNYO_AGENT_ISOLATION_MODE", "sandboxed");

    const options = buildSessionOptions(
      defaultSessionInput({
        permissionMode: "bypassPermissions",
        permissionScope: "full",
        sandboxEnabled: false,
      }),
      { OMNYO_AGENT_ISOLATION_MODE: "" },
    );

    expect(options.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
  });

  it("lets sandboxed commands reach the Omnyo server named in OMNYO_SERVER_URL", () => {
    const options = buildSessionOptions(
      defaultSessionInput({ permissionMode: "auto" }),
      { OMNYO_SERVER_URL: "https://omnyo.example.test" },
    );

    expect(options.sandbox?.network).toEqual({
      allowLocalBinding: true,
      allowedDomains: ["omnyo.example.test"],
    });
  });

  it("keeps plan sessions on native gating without the workspace sandbox", () => {
    const options = buildSessionOptions(
      defaultSessionInput({
        permissionMode: "plan",
        additionalWorkspaceWriteRoots: ["/repo/.git/worktrees/bb13"],
      }),
      {},
    );

    expect(options.permissionMode).toBe("plan");
    expect(options.sandbox).toBeUndefined();
    expect(options.additionalDirectories).toBeUndefined();
  });

  it("leaves the Claude sandbox off when the sandbox setting is disabled", () => {
    const options = buildSessionOptions(
      defaultSessionInput({
        permissionMode: "acceptEdits",
        sandboxEnabled: false,
        additionalWorkspaceWriteRoots: ["/repo/.git/worktrees/bb13"],
      }),
      {},
    );

    expect(options.permissionMode).toBe("acceptEdits");
    expect(options).not.toHaveProperty("sandbox");
    expect(options.additionalDirectories).toEqual([
      "/repo/.git/worktrees/bb13",
    ]);
  });

  it.each([
    {
      name: "an embedded dollar skill",
      input: [
        {
          type: "text",
          text: "Use $review but keep $PATH and $review",
          mentions: [skillMention(4, "$", "review")],
        },
      ],
      expected: "/review Use review but keep $PATH and $review",
    },
    {
      name: "an embedded slash skill",
      input: [
        {
          type: "text",
          text: "Please use /review on this",
          mentions: [skillMention(11, "/", "review")],
        },
      ],
      expected: "/review Please use review on this",
    },
    {
      name: "a trailing dollar skill",
      input: [
        {
          type: "text",
          text: "use the $review",
          mentions: [skillMention(8, "$", "review")],
        },
      ],
      expected: "/review use the review",
    },
    {
      name: "a leading dollar skill",
      input: [
        {
          type: "text",
          text: "$review the diff",
          mentions: [skillMention(0, "$", "review")],
        },
      ],
      expected: "/review the diff",
    },
    {
      name: "a skill in a later input fragment",
      input: [
        { type: "text", text: "Inspect this fixture.", mentions: [] },
        {
          type: "text",
          text: "$review",
          mentions: [skillMention(0, "$", "review")],
        },
      ],
      expected: "/review Inspect this fixture.\nreview",
    },
    {
      name: "several selected skills",
      input: [
        {
          type: "text",
          text: "Run $lint then $review",
          mentions: [
            skillMention(4, "$", "lint"),
            skillMention(15, "$", "review"),
          ],
        },
      ],
      expected: "Run /lint then /review",
    },
  ])(
    "sends $name to Claude as a leading command only when it is the only selection",
    async ({ input, expected }) => {
      const threadId = "thread-selected-skill";
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });
      const call = env.latestCall();

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        input,
      });

      expect(await readNextPromptText(call)).toBe(expected);
      await turnPromise;
      await env.stop(threadId);
    },
  );

  it("dispatches an inbound request whose id collides with a pending Omnyo request", async () => {
    const threadId = "thread-colliding-request-id";
    await env.session.startThread({
      threadId,
      extra: { instructionMode: "append" },
    });

    const { questionRequest, resultPromise } = await env.forwardAskUserQuestion(
      { toolUseID: "tool-question-collision" },
    );

    const collidingId = questionRequest.id;

    if (collidingId === undefined) {
      throw new Error("Expected a pending bridge request id");
    }

    let questionSettled = false;
    void resultPromise.then(() => {
      questionSettled = true;
    });

    handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: collidingId,
        method: "turn/start",
        params: {
          threadId,
          providerThreadId: threadId,
          input: [{ type: "text", text: "colliding turn", mentions: [] }],
          clientRequestId: "creq_abcdefghjk",
          options: claudeOptions(),
        },
      }),
    );
    await env.flushWork();

    await expect(readNextPromptText(env.latestCall())).resolves.toBe(
      "colliding turn",
    );
    expect(questionSettled).toBe(false);

    env.respond(collidingId, { kind: "user_question", behavior: "deny" });
    await expect(resultPromise).resolves.toMatchObject({ behavior: "deny" });
    await env.stop(threadId);
  });

  it("answers a schema-invalid request with an error instead of dropping it", async () => {
    const invalidParams = await env.session.request("turn/start", {
      threadId: "thread-invalid-params",
      providerThreadId: "thread-invalid-params",
      input: [{ type: "text", text: "hi", mentions: [] }],
      clientRequestId: "not-a-client-request-id",
      options: {
        permissionMode: "accept-edits",
        permissionScope: "workspace",
        approvalReviewer: "user",
        permissionEscalation: "ask",
        providerOptions: {},
      },
    });

    expect(invalidParams.error?.code).toBe(-32602);
    expect(invalidParams.error?.message).toContain("clientRequestId");

    const unknownMethod = await env.session.request("turn/teleport", {
      threadId: "thread-unknown",
    });

    expect(unknownMethod.error).toMatchObject({
      code: -32601,
      message: "Unknown method: turn/teleport",
    });
  });

  it("does not answer a response line that matches no pending request", async () => {
    handleLine(JSON.stringify({ jsonrpc: "2.0", id: 4, result: {} }));
    await env.flushWork();
    expect(env.session.messages).toEqual([]);
  });

  it("returns the bridge-owned Claude model list from the SDK probe", async () => {
    const { binDir, executablePath } = createTempClaudeExecutable(tempDirs);
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi.fn().mockResolvedValue({
        models: [
          {
            value: "default",
            resolvedModel: "claude-opus-5[1m]",
            displayName: "Default (recommended)",
            description: "Opus 5 with 1M context",
          },
          {
            value: "opus[1m]",
            resolvedModel: "claude-opus-5[1m]",
            displayName: "Opus",
            description: "Opus 5 with 1M context",
          },
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5",
          },
        ],
      }),
      close,
    });

    const { models, selectedOnlyModels } = await listClaudeCodeBridgeModels({
      PATH: binDir,
    });

    expect(models.map((model) => model.model)).toEqual([
      "claude-opus-5[1m]",
      "claude-sonnet-5",
    ]);
    expect(models.filter((model) => model.isDefault)).toEqual([
      expect.objectContaining({
        model: "claude-opus-5[1m]",
        displayName: "Opus 5 (1M)",
      }),
    ]);
    expect(selectedOnlyModels.map((model) => model.model)).toEqual([
      "opus[1m]",
      "sonnet",
    ]);
    expect(queryMock).toHaveBeenCalledWith({
      prompt: ".",
      options: expect.objectContaining({
        maxTurns: 0,
        pathToClaudeCodeExecutable: executablePath,
        persistSession: false,
      }),
    });
    const probeOptions = queryMock.mock.calls.at(-1)?.[0]?.options;
    expect(probeOptions).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(probeOptions).not.toHaveProperty("permissionMode");
    expect(close).toHaveBeenCalledOnce();
  });

  it("treats an empty Claude model report as a discovery failure", async () => {
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi.fn().mockResolvedValue({ models: [] }),
      close,
    });

    await expect(listClaudeCodeBridgeModels(process.env)).rejects.toThrow(
      "Claude Code reported no models.",
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it("recovers model discovery when an inherited model conflicts with client data", async () => {
    const failedClose = vi.fn();
    const recoveredClose = vi.fn();
    queryMock
      .mockReturnValueOnce({
        initializationResult: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "Error: --client-data-url: the document covers models matching ^claude-current, and this session runs claude-previous; pass the matching --model.",
            ),
          ),
        close: failedClose,
      })
      .mockReturnValueOnce({
        initializationResult: vi.fn().mockResolvedValue({
          models: [
            {
              value: "sonnet",
              resolvedModel: "claude-sonnet-5",
              displayName: "Sonnet",
              description: "Sonnet 5",
            },
          ],
        }),
        close: recoveredClose,
      });

    const envVars = {
      ...process.env,
      ANTHROPIC_MODEL: "claude-previous",
      CLAUDE_CODE_CLIENT_DATA_URL: "https://example.com/client-data",
    };

    await expect(listClaudeCodeBridgeModels(envVars)).resolves.toMatchObject({
      models: [expect.objectContaining({ model: "claude-sonnet-5" })],
    });
    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[1]?.[0]?.options.env).toEqual({
      ...envVars,
      ANTHROPIC_MODEL: undefined,
    });
    expect(envVars.ANTHROPIC_MODEL).toBe("claude-previous");
    expect(failedClose).toHaveBeenCalledOnce();
    expect(recoveredClose).toHaveBeenCalledOnce();
  });

  it("propagates Claude model discovery failures and closes the probe", async () => {
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi
        .fn()
        .mockRejectedValue(new Error("temporary discovery failure")),
      close,
    });

    await expect(listClaudeCodeBridgeModels(process.env)).rejects.toThrow(
      "temporary discovery failure",
    );
    expect(queryMock).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("lists pooled accounts' models before probing the CLI and survives CLI failure", async () => {
    const close = vi.fn();
    queryMock.mockReturnValueOnce({
      initializationResult: vi.fn().mockResolvedValue({
        models: [
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5",
          },
        ],
      }),
      close,
    });

    const queryCalledBeforeFetch: boolean[] = [];

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => {
        queryCalledBeforeFetch.push(
          queryMock.mock.calls.length > 0 || close.mock.calls.length > 0,
        );

        return Response.json({
          data: [{ id: "claude-sonnet-5", display_name: "Sonnet 5" }],
          has_more: false,
          last_id: null,
        });
      });

    try {
      await expect(
        listClaudeCodeBridgeModels({
          OMNYO_CLAUDE_MODELS_URL: "http://127.0.0.1:1/hub/claude/v1/models",
          ANTHROPIC_AUTH_TOKEN: "hub-token",
        }),
      ).resolves.toMatchObject({
        models: [expect.objectContaining({ model: "claude-sonnet-5" })],
      });
      expect(queryCalledBeforeFetch).toEqual([false]);
      expect(close).toHaveBeenCalledTimes(1);

      queryMock.mockReturnValueOnce({
        initializationResult: async () => {
          throw new Error("Not logged in");
        },
        close,
      });

      await expect(
        listClaudeCodeBridgeModels({
          OMNYO_CLAUDE_MODELS_URL: "http://127.0.0.1:1/hub/claude/v1/models",
          ANTHROPIC_AUTH_TOKEN: "hub-token",
        }),
      ).resolves.toMatchObject({
        models: [expect.objectContaining({ model: "claude-sonnet-5" })],
      });
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("preserves host settings while blocking model fallback by default on thread/start", async () => {
    const originalHome = process.env.HOME;
    process.env.HOME = "/Users/test-omnyo";

    try {
      await env.session.startThread({
        threadId: "thread-home-config",
        options: claudeOptions("accept-edits-ask", {
          model: "claude-opus-5-5",
          envVars: {
            CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
            CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "0",
          },
        }),
        extra: { instructionMode: "append" },
      });

      const queryOptions = env.latestOptions();
      expect(queryOptions.env?.HOME).toBe("/Users/test-omnyo");
      expect(queryOptions.env?.CLAUDE_CODE_ENTRYPOINT).toBe(
        process.env.CLAUDE_CODE_ENTRYPOINT,
      );
      expect(queryOptions.env?.CLAUDE_AGENT_SDK_CLIENT_APP).toBe(
        process.env.CLAUDE_AGENT_SDK_CLIENT_APP,
      );
      expect(queryOptions.settingSources).toEqual(["user", "project", "local"]);
      expect(queryOptions.model).toBe("claude-opus-5-5");
      expect(queryOptions.env).toMatchObject({
        CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
        CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
      });
      expect(queryOptions.settings).toMatchObject({
        switchModelsOnFlag: false,
        env: {
          CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
          CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
        },
      });
      await env.stop("thread-home-config");
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
    }
  });

  it.each(["open", "background", "completed", "completed-background"] as const)(
    "unexpected EOF settles the current %s turn once without replay",
    async (mode) => {
      const threadId = `thread-unexpected-eof-${mode}`;
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "Synthetic task",
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;
      const query = env.queries[0];

      if (mode === "background" || mode === "completed-background") {
        query.emit(
          createAssistantToolUseMessage({
            parentToolUseId: null,
            toolName: "Agent",
            toolUseId: "eof-agent",
            toolInput: {
              prompt: "Synthetic background task",
              run_in_background: true,
            },
          }),
        );
        query.emit({
          type: "system",
          subtype: "task_started",
          task_id: "eof-task",
          tool_use_id: "eof-agent",
          task_type:
            mode === "completed-background" ? "local_bash" : "local_agent",
          description: "Synthetic task",
          uuid: "00000000-0000-4000-8000-000000000077",
          session_id: threadId,
        });
      }

      if (mode !== "open") query.emit(createSuccessfulResultMessage(threadId));
      await env.flushWork();
      query.finish();
      await env.flushWork();

      const events = env.session.assembledEvents();
      const completions = events.filter((e) => e.type === "turn/completed");

      expect(completions).toHaveLength(1);
      expect(completions[0]).toMatchObject({
        status: mode.startsWith("completed") ? "completed" : "failed",
      });

      if (mode === "background" || mode === "completed-background") {
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item/backgroundTask/completed",
            item: expect.objectContaining({
              status: "interrupted",
              taskStatus: "stopped",
              summary: expect.stringContaining("execution outcome is unknown"),
            }),
          }),
        );
      }

      expect(queryMock).toHaveBeenCalledOnce();
      query.finish();
      await env.flushWork();
      expect(
        env.session
          .assembledEvents()
          .filter((e) => e.type === "turn/completed"),
      ).toHaveLength(1);
      await env.stop(threadId);
    },
  );

  it.each(["interrupt", "release", "replace"] as const)(
    "settles open background tasks when a %s closes the session",
    async (closeKind) => {
      const threadId = `thread-close-settles-${closeKind}`;
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "Synthetic task",
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;

      env.queries[0]?.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolName: "Bash",
          toolUseId: "close-bash",
          toolInput: { command: "sleep 600", run_in_background: true },
        }),
      );
      env.queries[0]?.emit({
        type: "system",
        subtype: "task_started",
        task_id: "close-task",
        tool_use_id: "close-bash",
        task_type: "local_bash",
        is_backgrounded: true,
        description: "Sleep for ten minutes",
        uuid: "00000000-0000-4000-8000-000000000078",
        session_id: threadId,
      });
      env.queries[0]?.emit(createSuccessfulResultMessage(threadId));
      await env.flushWork();

      const closePromise =
        closeKind === "replace"
          ? env.session.startThread({
              threadId,
              extra: { instructionMode: "append" },
            })
          : env.session.stopThread(threadId, threadId, closeKind);

      await env.flushWork();
      env.queries[0]?.finish();
      await closePromise;
      await env.flushWork();

      const settlements = env.session
        .assembledEvents()
        .filter(
          (e) =>
            e.type === "item/backgroundTask/completed" &&
            e.item.type === "backgroundTask" &&
            e.item.familyId === "close-task",
        );

      expect(settlements).toHaveLength(1);
      expect(settlements[0]).toMatchObject({
        item: { status: "interrupted", taskStatus: "stopped" },
      });
      await env.stop(threadId);
    },
  );

  it.each(["release", "replace", "shutdown"] as const)(
    "closes background tasks without settling the open turn on %s",
    async (closeKind) => {
      const exitSpy = vi
        .spyOn(process, "exit")
        .mockImplementation((() => undefined) as never);

      try {
        const threadId = `thread-close-keeps-turn-${closeKind}`;
        await env.session.startThread({
          threadId,
          extra: { instructionMode: "append" },
        });

        const turnPromise = env.session.startTurn({
          threadId,
          providerThreadId: threadId,
          text: "Synthetic task",
        });

        await readNextPrompt(env.latestCall());
        await turnPromise;

        env.queries[0]?.emit(
          createAssistantToolUseMessage({
            parentToolUseId: null,
            toolName: "Bash",
            toolUseId: "keep-bash",
            toolInput: { command: "sleep 600", run_in_background: true },
          }),
        );
        env.queries[0]?.emit({
          type: "system",
          subtype: "task_started",
          task_id: "keep-task",
          tool_use_id: "keep-bash",
          task_type: "local_bash",
          is_backgrounded: true,
          description: "Sleep for ten minutes",
          uuid: "00000000-0000-4000-8000-000000000079",
          session_id: threadId,
        });
        await env.flushWork();

        const closePromise =
          closeKind === "release"
            ? env.session.stopThread(threadId, threadId, "release")
            : closeKind === "replace"
              ? env.session.startThread({
                  threadId,
                  extra: { instructionMode: "append" },
                })
              : (async () => {
                  experimental_providerBridge.onSigterm?.();
                })();

        await env.flushWork();
        env.queries[0]?.finish();

        if (closeKind === "shutdown") {
          await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0), {
            timeout: 8_000,
          });
        } else {
          await closePromise;
        }

        await env.flushWork();

        const events = env.session.assembledEvents();
        expect(
          events.filter(
            (e) =>
              e.type === "item/backgroundTask/completed" &&
              e.item.type === "backgroundTask" &&
              e.item.familyId === "keep-task",
          ),
        ).toHaveLength(1);
        expect(events.filter((e) => e.type === "turn/completed")).toHaveLength(
          0,
        );
        await env.stop(threadId);
      } finally {
        exitSpy.mockRestore();
      }
    },
  );

  describe("prompt attachment text markers", () => {
    it.each([
      {
        name: "emits a path-bearing marker for a localImage attachment",
        threadId: "thread-marker-local-image",
        input: [
          { type: "text", text: "Describe this" },
          {
            type: "localImage",
            path: "/staged/runtime-attachments/req-1/000-screenshot.png",
          },
        ] as JsonValue[],
        expected:
          "Describe this\n[Attached image. It is on disk at /staged/runtime-attachments/req-1/000-screenshot.png — use the Read tool to view it.]",
      },
      {
        name: "emits a name+mime+size marker for a localFile with full metadata",
        threadId: "thread-marker-local-file-full",
        input: [
          { type: "text", text: "Summarize this" },
          {
            type: "localFile",
            path: "/staged/runtime-attachments/req-2/000-report.pdf",
            name: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 12345,
          },
        ] as JsonValue[],
        expected:
          'Summarize this\n[Attached file "report.pdf" (application/pdf, 12345 bytes). It is on disk at /staged/runtime-attachments/req-2/000-report.pdf — use the Read tool to view it.]',
      },
      {
        name: "omits missing fields from the localFile marker",
        threadId: "thread-marker-local-file-minimal",
        input: [
          {
            type: "localFile",
            path: "/staged/runtime-attachments/req-3/000-data.csv",
          },
        ] as JsonValue[],
        expected:
          "[Attached file. It is on disk at /staged/runtime-attachments/req-3/000-data.csv — use the Read tool to view it.]",
      },
      {
        name: "emits a URL marker for a remote image attachment",
        threadId: "thread-marker-image-url",
        input: [
          { type: "text", text: "Compare to:" },
          { type: "image", url: "https://example.com/cat.png" },
        ] as JsonValue[],
        expected: "Compare to:\n[Attached image: https://example.com/cat.png]",
      },
      {
        name: "accepts an attachment-only turn (no text fragments)",
        threadId: "thread-marker-attachment-only",
        input: [
          {
            type: "localImage",
            path: "/staged/runtime-attachments/req-4/000-only.png",
          },
        ] as JsonValue[],
        expected:
          "[Attached image. It is on disk at /staged/runtime-attachments/req-4/000-only.png — use the Read tool to view it.]",
      },
    ])("$name", async ({ threadId, input, expected }) => {
      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        input,
      });

      const text = await readNextPromptText(env.latestCall());
      await turnPromise;
      await env.stop(threadId);
      expect(text).toBe(expected);
    });
  });

  describe("canonical skills/configure", () => {
    it("assembles a local plugin per generic skill root and loads them on canonical sessions", async () => {
      const stagedRoot = mkdtempSync(
        join(tmpdir(), "omnyo-claude-skill-roots-"),
      );

      tempDirs.push(stagedRoot);
      const rootA = join(stagedRoot, "a", "skills");
      const rootB = join(stagedRoot, "b", "skills");

      for (const root of [rootA, rootB]) {
        mkdirSync(join(root, "demo"), { recursive: true });
        writeFileSync(join(root, "demo", "SKILL.md"), "---\nname: demo\n---\n");
      }

      try {
        await env.session.request("skills/configure", {
          roots: [
            {
              id: "root_a",
              path: rootA,
              skills: [{ name: "demo", description: "" }],
            },
            {
              id: "root_b",
              path: rootB,
              skills: [{ name: "demo", description: "" }],
            },
          ],
        });

        await env.session.startThread({
          threadId: "thread-canonical-skills",
          options: claudeOptions("full"),
          extra: { instructionMode: "append" },
        });

        const options = env.latestOptions() as {
          plugins?: { type: string; path: string }[];
        };

        expect(options.plugins).toHaveLength(2);
        expect(options).not.toHaveProperty("skills");
        const [pluginA, pluginB] = options.plugins ?? [];
        expect(pluginA?.type).toBe("local");
        expect(pluginB?.type).toBe("local");
        expect(pluginA?.path).not.toBe(pluginB?.path);

        for (const [plugin, root] of [
          [pluginA, rootA],
          [pluginB, rootB],
        ] as const) {
          if (plugin === undefined) throw new Error("expected a plugin");

          expect(
            JSON.parse(
              readFileSync(
                join(plugin.path, ".claude-plugin", "plugin.json"),
                "utf8",
              ),
            ),
          ).toMatchObject({ skills: "./skills" });
          expect(readlinkSync(join(plugin.path, "skills"))).toBe(root);
        }

        await env.stop("thread-canonical-skills");
      } finally {
        await env.session.request("skills/configure", { roots: [] });
      }
    });
  });

  describe("canonical model context-window hint", () => {
    it("keeps model fallback blocked when the turn environment rebuilds the same provider session", async () => {
      const threadId = "thread-env-change";

      const { providerThreadId } = await env.session.startThread({
        threadId,
        options: claudeOptions("full", {
          envVars: {
            PLUGIN_ACCESS_TOKEN: "first",
            CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
            CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "0",
          },
          providerOptions: { disable1MContext: true },
        }),
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId,
        text: "continue",
        clientRequestId: "creq_23456789ab",
        options: claudeOptions("full", {
          envVars: {
            PLUGIN_ACCESS_TOKEN: "second",
            CLAUDE_CODE_NO_MODEL_FALLBACK: "0",
            CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "0",
          },
        }),
      });

      await env.flushWork();

      expect(env.queries).toHaveLength(2);
      expect(env.queries[0]?.close).toHaveBeenCalledOnce();
      expect(env.latestOptions()).toMatchObject({
        env: {
          PLUGIN_ACCESS_TOKEN: "second",
          CLAUDE_CODE_DISABLE_1M_CONTEXT: "1",
          CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
          CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
        },
        settings: {
          switchModelsOnFlag: false,
          env: {
            CLAUDE_CODE_NO_MODEL_FALLBACK: "1",
            CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
          },
        },
        resume: providerThreadId,
      });
      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "continue",
      );
      await turnPromise;
      expect(env.session.notifications("session/replaced")).toContainEqual(
        expect.objectContaining({
          params: expect.objectContaining({
            contextLost: false,
            providerThreadId,
            reason:
              "Execution settings changed; the Claude session was rebuilt to apply them.",
            showRuntimeNote: true,
            threadId,
          }),
        }),
      );
      await env.stop(threadId, providerThreadId);
    });

    it("uses Fable's Claude Code capacity through a custom API endpoint", async () => {
      const threadId = "thread-context-hint";
      await env.session.startThread({
        threadId,
        options: claudeOptions("full", {
          model: "claude-fable-5",
          envVars: { ANTHROPIC_BASE_URL: "http://127.0.0.1:8317" },
        }),
        extra: { instructionMode: "append" },
      });

      expect(env.latestOptions().env?.ANTHROPIC_BASE_URL).toBe(
        "http://127.0.0.1:8317",
      );

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "hello",
        clientRequestId: "creq_23456789ab",
        options: claudeOptions("full", { model: "claude-fable-5" }),
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;

      env.queries[0]?.emit({
        ...createSuccessfulResultMessage("session-1"),
        usage: {
          ...createResultUsage(),
          input_tokens: 100,
          output_tokens: 20,
          cache_creation_input_tokens: 30,
          cache_read_input_tokens: 40,
        },
        modelUsage: {
          "claude-fable-5": {
            inputTokens: 100,
            outputTokens: 20,
            cacheReadInputTokens: 40,
            cacheCreationInputTokens: 30,
            webSearchRequests: 0,
            costUSD: 0,
            contextWindow: 200_000,
            maxOutputTokens: 32_000,
          },
        },
      });
      await env.flushWork();

      const events = env.session.assembledEvents();

      const contextWindowEvents = events.filter(
        (
          event,
        ): event is Extract<
          ThreadEvent,
          { type: "thread/contextWindowUsage/updated" }
        > => event.type === "thread/contextWindowUsage/updated",
      );

      expect(contextWindowEvents.at(-1)?.contextWindowUsage).toMatchObject({
        modelContextWindow: 1_000_000,
      });

      const tokenUsageEvents = events.filter(
        (
          event,
        ): event is Extract<
          ThreadEvent,
          { type: "thread/tokenUsage/updated" }
        > => event.type === "thread/tokenUsage/updated",
      );

      expect(tokenUsageEvents.at(-1)?.tokenUsage).toMatchObject({
        modelContextWindow: 1_000_000,
      });
      void getProviderThreadId;
    });

    it("resumes a forked Claude session with its fork time so it does not restore the source session's scheduled tasks", async () => {
      const root = mkdtempSync(join(tmpdir(), "omnyo-claude-fork-"));
      tempDirs.push(root);
      const configDir = join(root, "config");
      const transcriptDir = join(configDir, "projects", "-tmp-worktree");
      mkdirSync(transcriptDir, { recursive: true });
      const sourceSessionId = randomUUID();
      const messageIds = [randomUUID(), randomUUID()];
      writeFileSync(
        join(transcriptDir, `${sourceSessionId}.jsonl`),
        [
          { role: "user", text: "schedule a job every minute" },
          { role: "assistant", text: "scheduled" },
        ]
          .map((message, index) =>
            JSON.stringify({
              type: message.role,
              uuid: messageIds[index],
              parentUuid: index === 0 ? null : messageIds[index - 1],
              sessionId: sourceSessionId,
              cwd: "/tmp/worktree",
              isSidechain: false,
              timestamp: `2026-10-26T00:00:0${index}.000Z`,
              message: { role: message.role, content: message.text },
            }),
          )
          .join("\n") + "\n",
      );

      const actualSdk = await vi.importActual<
        typeof import("@anthropic-ai/claude-agent-sdk")
      >("@anthropic-ai/claude-agent-sdk");

      vi.stubEnv("CLAUDE_CONFIG_DIR", configDir);
      forkSessionMock.mockImplementationOnce(actualSdk.forkSession);

      const options = claudeOptions("full", {
        envVars: { CLAUDE_CONFIG_DIR: configDir },
      });

      const resumedEnv = () =>
        env.latestOptions().env?.CLAUDE_CODE_RESUME_SOURCE_ALIVE;

      const beforeFork = new Date().toISOString();

      const forkResponse = await env.session.request("thread/fork", {
        threadId: "side-chat",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        sourceProviderThreadId: sourceSessionId,
        options: options as unknown as Parameters<
          typeof env.session.request
        >[1] extends Record<string, unknown>
          ? Parameters<typeof env.session.request>[1][string]
          : never,
      });

      const { providerThreadId } = forkResponse.result as {
        providerThreadId: string;
      };

      const afterFork = new Date().toISOString();
      const forkTime = resumedEnv();
      expect(env.latestOptions().resume).toBe(providerThreadId);
      expect(forkTime).toBeDefined();
      expect(forkTime! >= beforeFork && forkTime! <= afterFork).toBe(true);

      const turnPromise = env.session.startTurn({
        threadId: "side-chat",
        providerThreadId,
        clientRequestId: "creq_23456789ab",
        text: "continue",
        options: claudeOptions("full", {
          envVars: { ...options.envVars, PLUGIN_ACCESS_TOKEN: "rotated" },
        }),
      });

      await env.flushWork();
      expect(env.queries).toHaveLength(2);
      expect(env.latestOptions()).toMatchObject({
        env: { PLUGIN_ACCESS_TOKEN: "rotated" },
        resume: providerThreadId,
      });
      expect(resumedEnv()).toBe(forkTime);
      await expect(readNextPromptText(env.latestCall())).resolves.toBe(
        "continue",
      );
      await turnPromise;

      await env.session.request("thread/resume", {
        threadId: "side-chat-after-restart",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId,
        options: options as unknown as never,
      });
      expect(env.latestOptions().resume).toBe(providerThreadId);
      expect(resumedEnv()).toBe(forkTime);

      await env.session.request("thread/resume", {
        threadId: "source-thread",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        providerThreadId: sourceSessionId,
        options: options as unknown as never,
      });
      expect(env.latestOptions().resume).toBe(sourceSessionId);
      expect(resumedEnv()).toBeUndefined();
    });

    it("keeps context usage when a stale context read finishes after the next prompt is sent", async () => {
      const report = (rawMaxTokens: number) => ({
        categories: [{ name: "Provider category", tokens: 450 }],
        totalTokens: 450,
        rawMaxTokens,
        model: "claude-test",
        isAutoCompactEnabled: false,
      });

      const contextReads = vi.fn().mockResolvedValue(report(200_000));
      contextQueryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        query.getContextUsage = contextReads;

        return query;
      });
      let resolveReport!: (report: unknown) => void;
      contextReads.mockReturnValueOnce(report(200_000)).mockReturnValueOnce(
        new Promise<unknown>((resolve) => {
          resolveReport = resolve;
        }),
      );
      const threadId = "thread-stale-context-read";

      const usageEvents = () =>
        env.session
          .assembledEvents()
          .flatMap((event) =>
            event.type === "thread/contextWindowUsage/updated"
              ? [event.contextWindowUsage]
              : [],
          );

      const startTurn = async (text: string) => {
        const turnPromise = env.session.startTurn({
          threadId,
          providerThreadId: threadId,
          text,
        });

        await readNextPrompt(env.latestCall());
        await turnPromise;
      };

      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });
      await startTurn("first");
      env.queries[0]!.emit(createSystemInitMessage(threadId));
      await vi.waitFor(() =>
        expect(usageEvents().at(-1)?.snapshot?.usedTokens).toBe(450),
      );
      env.queries[0]!.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "first-turn",
        }),
      );
      env.queries[0]!.emit(createSuccessfulResultMessage(threadId));
      await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));

      await startTurn("second");
      env.queries[0]!.emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Working" },
        },
        parent_tool_use_id: null,
        uuid: "00000000-0000-4000-8000-000000000005",
        session_id: threadId,
      });
      resolveReport(report(1_000_000));
      await env.flushWork();
      env.queries[0]!.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "after-stale-read",
        }),
      );

      await vi.waitFor(() =>
        expect(usageEvents().at(-1)).toMatchObject({
          usedTokens: 0,
          modelContextWindow: 1_000_000,
        }),
      );
      expect(
        usageEvents()
          .slice(1)
          .map((usage) => usage.usedTokens),
      ).not.toContain(null);
      await env.stop(threadId);
    });

    it("does not report the pre-compaction request size when a stale read finishes after compaction", async () => {
      const report = {
        categories: [{ name: "Provider category", tokens: 450 }],
        totalTokens: 450,
        rawMaxTokens: 200_000,
        model: "claude-test",
        isAutoCompactEnabled: false,
      };

      let resolveReport!: (report: unknown) => void;

      const contextReads = vi
        .fn()
        .mockResolvedValueOnce(report)
        .mockReturnValueOnce(
          new Promise<unknown>((resolve) => {
            resolveReport = resolve;
          }),
        );

      contextQueryMock.mockImplementation(() => {
        const query = createControlledClaudeQuery();
        query.getContextUsage = contextReads;

        return query;
      });
      const threadId = "thread-stale-read-after-compaction";

      const usageEvents = () =>
        env.session
          .assembledEvents()
          .flatMap((event) =>
            event.type === "thread/contextWindowUsage/updated"
              ? [event.contextWindowUsage]
              : [],
          );

      await env.session.startThread({
        threadId,
        extra: { instructionMode: "append" },
      });

      const turnPromise = env.session.startTurn({
        threadId,
        providerThreadId: threadId,
        text: "fill the context",
      });

      await readNextPrompt(env.latestCall());
      await turnPromise;
      env.queries[0]!.emit(createSystemInitMessage(threadId));
      await vi.waitFor(() =>
        expect(usageEvents().at(-1)?.snapshot?.usedTokens).toBe(450),
      );
      env.queries[0]!.emit(
        createAssistantToolUseMessage({
          parentToolUseId: null,
          toolInput: { command: "pwd" },
          toolName: "Bash",
          toolUseId: "before-compaction",
        }),
      );
      await vi.waitFor(() => expect(usageEvents().at(-1)?.usedTokens).toBe(0));

      env.queries[0]!.emit({
        type: "system",
        subtype: "compact_boundary",
        uuid: "00000000-0000-4000-8000-000000000002",
        session_id: threadId,
        compact_metadata: {
          trigger: "auto",
          pre_tokens: 450,
          post_tokens: 100,
        },
      });
      await vi.waitFor(() => expect(contextReads).toHaveBeenCalledTimes(2));
      env.queries[0]!.emit({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Continuing" },
        },
        parent_tool_use_id: null,
        uuid: "00000000-0000-4000-8000-000000000003",
        session_id: threadId,
      });
      resolveReport(report);
      await env.flushWork();

      expect(usageEvents().at(-1)).toEqual({
        usedTokens: null,
        modelContextWindow: null,
        estimated: true,
      });
      await env.stop(threadId);
    });

    it.each([
      { request: "thread/start", reportsUnknownUsage: true },
      { request: "thread/resume", reportsUnknownUsage: false },
    ] as const)(
      "$request reports context usage as unknown only for a new conversation",
      async ({ request, reportsUnknownUsage }) => {
        const threadId = `thread-usage-after-${request}`;
        await env.session.request(request, {
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: claudeOptions("full"),
          threadId,
          ...(request === "thread/resume"
            ? { providerThreadId: "provider-thread-usage" }
            : {}),
        } as unknown as Parameters<typeof env.session.request>[1]);

        const unknownUsage = env.session
          .assembledEvents()
          .filter(
            (event) =>
              event.type === "thread/contextWindowUsage/updated" &&
              event.contextWindowUsage.usedTokens === null,
          );

        expect(unknownUsage).toHaveLength(reportsUnknownUsage ? 1 : 0);
        await env.stop(threadId);
      },
    );

    describe("Code Mode", () => {
      const CODE_MODE_ENV = { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" };

      function writeTranscript(args: {
        configDir: string;
        sessionId: string;
        entries: Record<string, JsonValue>[];
      }): void {
        const projectDir = join(args.configDir, "projects", "-tmp-worktree");
        mkdirSync(projectDir, { recursive: true });
        writeFileSync(
          join(projectDir, `${args.sessionId}.jsonl`),
          args.entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        );
      }

      function userEntry(sessionId: string): Record<string, JsonValue> {
        return {
          type: "user",
          uuid: randomUUID(),
          parentUuid: null,
          sessionId,
          message: { role: "user", content: "hello" },
        };
      }

      function lastQuerySettings(): unknown {
        return env.latestOptions().settings;
      }

      it.each([
        { codeModeEnabled: true, expected: CODE_MODE_ENV },
        { codeModeEnabled: false, expected: undefined },
      ])(
        "starts a new thread with settings.env $expected when codeModeEnabled=$codeModeEnabled",
        async ({ codeModeEnabled, expected }) => {
          await env.session.startThread({
            cwd: "/tmp/worktree",
            extra: { instructionMode: "append" },
            options: claudeOptions("full", {
              providerOptions: { codeModeEnabled },
            }),
            threadId: "code-mode-start",
          });

          expect(lastQuerySettings()).toEqual(
            expected === undefined
              ? expect.objectContaining({
                  env: expect.not.objectContaining(CODE_MODE_ENV),
                })
              : expect.objectContaining({
                  env: expect.objectContaining(expected),
                }),
          );
          await env.stop("code-mode-start");
        },
      );

      it.each([
        {
          name: "keeps Code Mode for a session started in it after the setting is turned off",
          marker: true,
          codeModeEnabled: false,
          expected: CODE_MODE_ENV,
        },
        {
          name: "resumes a session started without Code Mode without it while the setting is on",
          marker: false,
          codeModeEnabled: true,
          expected: undefined,
        },
      ])("$name", async ({ marker, codeModeEnabled, expected }) => {
        const configDir = mkdtempSync(
          join(tmpdir(), "omnyo-claude-code-mode-"),
        );

        tempDirs.push(configDir);
        const sessionId = randomUUID();
        writeTranscript({
          configDir,
          sessionId,
          entries: [
            ...(marker
              ? [{ type: "repl-mode", replMode: true, sessionId }]
              : []),
            { type: "session-owner", sessionId },
            userEntry(sessionId),
          ],
        });

        await env.session.request("thread/resume", {
          cwd: "/tmp/worktree",
          instructionMode: "append",
          options: claudeOptions("full", {
            envVars: { CLAUDE_CONFIG_DIR: configDir },
            providerOptions: { codeModeEnabled },
          }),
          providerThreadId: sessionId,
          threadId: "code-mode-resume",
        } as unknown as Parameters<typeof env.session.request>[1]);

        expect(queryMock).toHaveBeenLastCalledWith(
          expect.objectContaining({
            options: expect.objectContaining({ resume: sessionId }),
          }),
        );
        expect(lastQuerySettings()).toEqual(
          expected === undefined
            ? expect.objectContaining({
                env: expect.not.objectContaining(CODE_MODE_ENV),
              })
            : expect.objectContaining({
                env: expect.objectContaining(expected),
              }),
        );
        await env.stop("code-mode-resume", sessionId);
      });
    });
  });
});
