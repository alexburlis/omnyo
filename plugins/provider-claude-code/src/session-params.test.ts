import { describe, expect, it } from "vitest";
import type { RuntimePermissionPolicy } from "@omnyo/plugin-sdk/provider-bridge";
import {
  buildClaudeSessionParams,
  buildClaudeTurnParams,
  type ClaudeSessionExecutionOptions,
} from "./session-params.js";

const EXECUTION_CONTEXT = {
  model: "claude-sonnet-5",
  reasoningLevel: "high",
  claudeCodePermissionMode: "plan",
  workflowsEnabled: true,
  chromeEnabled: true,
  disable1MContext: false,
  allowModelFallback: true,
  sandboxEnabled: false,
  codeModeEnabled: true,
  fullAccessApprovalsEnabled: true,
  memoryEnabled: false,
  providerSubagentsEnabled: false,
  instructions: "Session instructions",
  envVars: { TEST_ENV_FLAG: "1" },
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} satisfies ClaudeSessionExecutionOptions;

function toCanonicalWireOptions(options: typeof EXECUTION_CONTEXT) {
  const {
    claudeCodePermissionMode,
    workflowsEnabled,
    chromeEnabled,
    disable1MContext,
    allowModelFallback,
    sandboxEnabled,
    codeModeEnabled,
    fullAccessApprovalsEnabled,
    memoryEnabled,
    providerSubagentsEnabled,
    ...core
  } = options;

  return {
    ...core,
    providerOptions: {
      claudeCodePermissionMode,
      workflowsEnabled,
      chromeEnabled,
      disable1MContext,
      allowModelFallback,
      sandboxEnabled,
      codeModeEnabled,
      fullAccessApprovalsEnabled,
      memoryEnabled,
      providerSubagentsEnabled,
    },
  };
}

const WORKSPACE_ACCEPT_EDITS_POLICY = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "deny",
} satisfies RuntimePermissionPolicy;

const WORKSPACE_AUTO_POLICY = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

const FULL_POLICY = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
} satisfies RuntimePermissionPolicy;

describe("buildClaudeSessionParams", () => {
  it("maps every claude-flavored knob out of the providerOptions bag", () => {
    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      dynamicTools: [
        { name: "tool", description: "desc", inputSchema: { type: "object" } },
      ],
      options: toCanonicalWireOptions(EXECUTION_CONTEXT),
    });

    expect(params).toMatchObject({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      permissionMode: "plan",
      workflowsEnabled: true,
      chromeEnabled: true,
      allowModelFallback: true,
      sandboxEnabled: false,
      codeModeEnabled: true,
      fullAccessApprovalsEnabled: true,
      memoryEnabled: false,
      providerSubagentsEnabled: false,
      model: "claude-sonnet-5",
      reasoningLevel: "high",
      serviceTier: "default",
      config: { envVars: { TEST_ENV_FLAG: "1" } },
    });
    expect(params.baseInstructions).toContain("Session instructions");
  });

  it("preserves dynamic tool presentation metadata when present and omits it when absent", () => {
    const presentation = {
      label: { pending: "Recording outcome", completed: "Recorded outcome" },
      icon: { glyph: "Toolbox" },
      suppress: true,
    };

    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      dynamicTools: [
        {
          name: "report_chat_outcome",
          description: "Record chat outcome",
          inputSchema: { type: "object" },
          presentation,
        },
        {
          name: "plain_tool",
          description: "Plain tool",
          inputSchema: { type: "object" },
        },
      ],
      options: FULL_POLICY,
    });

    expect(params.dynamicTools).toEqual([
      {
        name: "report_chat_outcome",
        description: "Record chat outcome",
        inputSchema: { type: "object" },
        presentation,
      },
      {
        name: "plain_tool",
        description: "Plain tool",
        inputSchema: { type: "object" },
      },
    ]);
  });

  it("falls back to provider defaults when the providerOptions bag is absent", () => {
    const params = buildClaudeSessionParams({
      threadId: "thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: FULL_POLICY,
    });

    expect(params).toMatchObject({
      workflowsEnabled: false,
      chromeEnabled: false,
      allowModelFallback: false,
      sandboxEnabled: true,
      codeModeEnabled: false,
      fullAccessApprovalsEnabled: false,
      permissionMode: "bypassPermissions",
      approvedPlanPermissionMode: "bypassPermissions",
      permissionEscalation: null,
    });

    expect(
      buildClaudeSessionParams({
        threadId: "thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...FULL_POLICY,
          providerOptions: { workflowsEnabled: false },
        },
      }).workflowsEnabled,
    ).toBe(false);
    expect(
      buildClaudeSessionParams({
        threadId: "thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          ...FULL_POLICY,
          providerOptions: { workflowsEnabled: true },
        },
      }).workflowsEnabled,
    ).toBe(true);
  });
});

const EXTRA_WORKSPACE_WRITE_ROOTS = [
  "/repo/.git/worktrees/bb13",
  "/repo/.git/objects",
];

function toWireOptionsWithRoots(args: {
  policy: RuntimePermissionPolicy;
  additionalWorkspaceWriteRoots: string[];
}) {
  return {
    ...args.policy,
    providerOptions: {
      workflowsEnabled: false,
      additionalWorkspaceWriteRoots: args.additionalWorkspaceWriteRoots,
    },
  };
}

describe("claude session workspace-write roots", () => {
  it("omits empty workspace-write roots", () => {
    expect(
      buildClaudeSessionParams({
        threadId: "omnyo-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: toWireOptionsWithRoots({
          policy: WORKSPACE_ACCEPT_EDITS_POLICY,
          additionalWorkspaceWriteRoots: [],
        }),
      }),
    ).not.toHaveProperty("additionalWorkspaceWriteRoots");
  });

  it("shares workspace roots with auto but omits them for full", () => {
    const shared = {
      cwd: "/tmp/worktree",
      instructionMode: "append" as const,
    };

    const autoParams = buildClaudeSessionParams({
      ...shared,
      threadId: "omnyo-thread-readonly",
      options: toWireOptionsWithRoots({
        policy: WORKSPACE_AUTO_POLICY,
        additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
      }),
    });

    const fullParams = buildClaudeSessionParams({
      ...shared,
      threadId: "omnyo-thread-full",
      options: toWireOptionsWithRoots({
        policy: FULL_POLICY,
        additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
      }),
    });

    expect(autoParams).toMatchObject({
      permissionMode: "auto",
      additionalWorkspaceWriteRoots: EXTRA_WORKSPACE_WRITE_ROOTS,
    });
    expect(fullParams).not.toHaveProperty("additionalWorkspaceWriteRoots");
  });
});

describe("claude session option passthrough", () => {
  it("passes through model, env vars, instructions, max reasoning level, and dynamic tools", () => {
    const params = buildClaudeSessionParams({
      threadId: "omnyo-thread-1",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      options: {
        ...WORKSPACE_ACCEPT_EDITS_POLICY,
        permissionEscalation: "ask",
        providerOptions: {
          workflowsEnabled: false,
        },
        model: "claude-opus-4-7",
        instructions: "Focus on the failing tests first.",
        reasoningLevel: "max",
        envVars: {
          "BAD.KEY": "ignored",
          TEST_VAR: "123",
        },
      },
      dynamicTools: [
        {
          name: "omnyo_test_ping",
          description: "Ping the host",
          inputSchema: {
            type: "object",
            properties: {
              ping: { type: "boolean" },
            },
            required: ["ping"],
          },
        },
      ],
    });

    expect(params).toMatchObject({
      threadId: "omnyo-thread-1",
      model: "claude-opus-4-7",
      reasoningLevel: "max",
      permissionMode: "acceptEdits",
      permissionEscalation: "ask",
      baseInstructions: expect.stringContaining(
        "Focus on the failing tests first.",
      ),
      dynamicTools: [
        {
          name: "omnyo_test_ping",
          description: "Ping the host",
          inputSchema: {
            type: "object",
            properties: {
              ping: { type: "boolean" },
            },
            required: ["ping"],
          },
        },
      ],
    });
    expect(params).toMatchObject({
      config: {
        envVars: { TEST_VAR: "123" },
      },
    });
    expect(
      (params as { config: { envVars: Record<string, string> } }).config
        .envVars,
    ).not.toHaveProperty("BAD.KEY");
  });
});

describe("buildClaudeTurnParams", () => {
  it("defaults model fallback off while preserving omitted live settings", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
    });

    expect(params.allowModelFallback).toBe(false);
    expect(params.workflowsEnabled).toBeUndefined();
    expect(params.chromeEnabled).toBeUndefined();
    expect(params.sandboxEnabled).toBeUndefined();
    expect(params.fullAccessApprovalsEnabled).toBeUndefined();
    expect(params.memoryEnabled).toBeUndefined();
    expect(params.providerSubagentsEnabled).toBeUndefined();
    expect(params.permissionEscalation).toBeNull();
    expect(params).not.toHaveProperty("serviceTier");
  });

  it("forwards fast service tier to Claude turns", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        ...FULL_POLICY,
        model: "claude-opus-5",
        serviceTier: "fast",
      },
    });

    expect(params.serviceTier).toBe("fast");
  });

  it("strips the /plan command mention that opened plan mode", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [
        {
          type: "text",
          text: "/plan inspect the failing test",
          mentions: [
            {
              start: 0,
              end: 5,
              resource: {
                kind: "command",
                trigger: "/",
                name: "plan",
                source: "command",
                origin: "user",
                label: "plan",
                argumentHint: null,
              },
            },
          ],
        },
      ],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { claudeCodePermissionMode: "plan" },
      },
    });

    expect(params.input).toEqual([
      { type: "text", text: "inspect the failing test", mentions: [] },
    ]);
    expect(params.claudeCodePermissionMode).toBe("plan");
  });

  it("omits claudeCodePermissionMode when the turn does not open plan mode", () => {
    const params = buildClaudeTurnParams({
      threadId: "thread-1",
      providerThreadId: "provider-1",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: { workflowsEnabled: true },
      },
    });

    expect(params).not.toHaveProperty("claudeCodePermissionMode");
  });

  it("preserves tool exposure, searchHint, catalogRevision, and omits plugins when skillRoots is empty", () => {
    const params = buildClaudeSessionParams({
      threadId: "thread-compact",
      cwd: "/tmp/worktree",
      instructionMode: "append",
      catalogRevision: "cat_1234567890abcdef12345678",
      skillRoots: [],
      dynamicTools: [
        {
          name: "omnyo_lookup",
          description: "Lookup procedures.",
          inputSchema: { type: "object" },
          exposure: "eager",
        },
        {
          name: "AskUserQuestion",
          description: "Ask the user.",
          inputSchema: { type: "object" },
          exposure: "deferred-native",
          searchHint: "ask question user decision",
        },
      ],
      options: toCanonicalWireOptions(EXECUTION_CONTEXT),
    });

    expect(params.catalogRevision).toBe("cat_1234567890abcdef12345678");
    expect(params).not.toHaveProperty("plugins");
    expect(params.dynamicTools).toEqual([
      {
        name: "omnyo_lookup",
        description: "Lookup procedures.",
        inputSchema: { type: "object" },
        exposure: "eager",
      },
      {
        name: "AskUserQuestion",
        description: "Ask the user.",
        inputSchema: { type: "object" },
        exposure: "deferred-native",
        searchHint: "ask question user decision",
      },
    ]);

    const turnParams = buildClaudeTurnParams({
      threadId: "thread-compact",
      providerThreadId: "provider-1",
      catalogRevision: "cat_1234567890abcdef12345678",
      input: [{ type: "text", text: "hi", mentions: [] }],
      options: {
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
        providerOptions: {},
      },
    });

    expect(turnParams.catalogRevision).toBe("cat_1234567890abcdef12345678");
  });
});
