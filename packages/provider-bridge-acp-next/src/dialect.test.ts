import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_ACP_DIALECT,
  CURSOR_ACP_DIALECT,
  GENERIC_ACP_DIALECT,
  GROK_ACP_DIALECT,
  OMP_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
  classifyAntigravityErrorText,
  grokContextUsageFromPromptResult,
  grokContextWindowSizeFromSessionModels,
  isAntigravityCapacityBanner,
  registerAcpDialect,
  resolveAcpDialect,
} from "./dialect.js";
import type { AcpToolCallUpdateEvent } from "./wire.js";

describe("resolveAcpDialect", () => {
  it("takes the dialect the registration named", () => {
    expect(
      resolveAcpDialect({ dialectId: "grok", command: "/opt/wrappers/agent" }),
    ).toBe(GROK_ACP_DIALECT);
    expect(resolveAcpDialect({ dialectId: "cursor", command: "node" })).toBe(
      CURSOR_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ dialectId: "opencode", command: "node" })).toBe(
      OPENCODE_ACP_DIALECT,
    );
  });

  it("falls back to the launch executable's base name", () => {
    expect(resolveAcpDialect({ command: "grok" })).toBe(GROK_ACP_DIALECT);
    expect(resolveAcpDialect({ command: "/usr/local/bin/grok" })).toBe(
      GROK_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "cursor-agent" })).toBe(
      CURSOR_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/opt/homebrew/bin/omp" })).toBe(
      OMP_ACP_DIALECT,
    );
    expect(resolveAcpDialect({ command: "/usr/local/bin/opencode" })).toBe(
      OPENCODE_ACP_DIALECT,
    );
  });

  it("is generic for a dialect id it does not ship", () => {
    expect(
      resolveAcpDialect({ dialectId: "amp", command: "cursor-agent" }),
    ).toBe(GENERIC_ACP_DIALECT);
    expect(resolveAcpDialect({ command: "amp" })).toBe(GENERIC_ACP_DIALECT);
  });
});

describe("registerAcpDialect", () => {
  it("makes a plugin's dialect the one its id resolves to, and lets a later registration replace it", () => {
    const first = { id: "amp-test", toolIdentity: () => ({ name: "first" }) };
    const second = { id: "amp-test", toolIdentity: () => ({ name: "second" }) };

    registerAcpDialect(first);
    expect(resolveAcpDialect({ dialectId: "amp-test", command: "node" })).toBe(
      first,
    );
    expect(resolveAcpDialect({ command: "amp-test" })).toBe(
      GENERIC_ACP_DIALECT,
    );

    registerAcpDialect(second);
    expect(resolveAcpDialect({ dialectId: "amp-test", command: "node" })).toBe(
      second,
    );
  });

  it("refuses an empty id and every id the bridge ships", () => {
    expect(() => registerAcpDialect({ id: " " })).toThrow("non-empty id");

    for (const id of ["acp", "cursor", "grok", "omp", "opencode"]) {
      expect(() => registerAcpDialect({ id })).toThrow(
        `ACP dialect id "${id}" is reserved by a built-in dialect.`,
      );
    }

    expect(resolveAcpDialect({ dialectId: "grok", command: "node" })).toBe(
      GROK_ACP_DIALECT,
    );
  });
});

const toolCall = (fields: Partial<AcpToolCallUpdateEvent>) =>
  ({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    ...fields,
  }) as AcpToolCallUpdateEvent;

describe("omp command results", () => {
  const result = (fields: Partial<AcpToolCallUpdateEvent>) =>
    OMP_ACP_DIALECT.commandResult?.(
      toolCall({
        kind: "execute",
        status: "completed",
        rawInput: { command: "command" },
        ...fields,
      }),
    );

  it("preserves omp's reported non-zero exit code", () => {
    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [
            {
              type: "text",
              text: "bad\n\nWall time: 0.50 seconds\n\nCommand exited with code 7",
            },
          ],
          details: { exitCode: 7, wallTimeMs: 500 },
        },
      }),
    ).toEqual({ exitCode: 7, output: "bad" });
  });

  it("does not remove suffix text that its structured details do not prove", () => {
    const output =
      "literal\n\nWall time: 1.24 seconds\n\nCommand exited with code 8";

    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [{ type: "text", text: output }],
          details: { exitCode: 7, wallTimeMs: 1_250 },
        },
      }),
    ).toEqual({ exitCode: 7, output });
  });

  it("does not infer zero for a timeout or signal", () => {
    expect(
      result({
        status: "failed",
        rawOutput: {
          content: [
            {
              type: "text",
              text: "partial\n\nWall time: 1.00 seconds\n\n[Command timed out after 1 seconds]",
            },
          ],
          details: { timedOut: true, wallTimeMs: 1_000 },
        },
      }),
    ).toEqual({
      output:
        "partial\n\nWall time: 1.00 seconds\n\n[Command timed out after 1 seconds]",
    });

    expect(
      result({
        rawOutput: {
          content: [
            { type: "text", text: "killed\n\nWall time: 0.25 seconds" },
          ],
          details: { signal: "SIGTERM", wallTimeMs: 250 },
        },
      }),
    ).toEqual({ output: "killed" });
  });

  it.each<Partial<AcpToolCallUpdateEvent>>([
    {
      kind: "other",
      rawOutput: {
        content: [{ type: "text", text: "hello\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
      },
    },
    {
      rawInput: { cells: [{ code: "1 + 1" }] },
      rawOutput: {
        content: [{ type: "text", text: "2\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
      },
    },
    {
      rawOutput: {
        content: [{ type: "text", text: "hello" }],
        details: { timeoutSeconds: 10 },
      },
    },
    {
      rawOutput: {
        content: [{ type: "text", text: "hello\n\nWall time: 0.25 seconds" }],
        details: { wallTimeMs: 250 },
        exit_code: 9,
      },
    },
  ])(
    "leaves a result without the foreground Bash proof to generic ACP",
    (fields) => {
      expect(result(fields)).toBeUndefined();
    },
  );
});

describe("OpenCode command results", () => {
  const normalize = (rawOutput: unknown) =>
    OPENCODE_ACP_DIALECT.normalizeCommandEvent?.(toolCall({ rawOutput }))
      .rawOutput;

  it("normalizes the recorded output and metadata envelope", () => {
    expect(
      normalize({
        output: "ok\n",
        metadata: { exit: 0, output: "ok\n", truncated: false },
      }),
    ).toEqual({
      output: "ok\n",
      metadata: { exit: 0, output: "ok\n", truncated: false },
      stdout: "ok\n",
      exitCode: 0,
    });
  });

  it("falls back to metadata.output when top-level output is not text", () => {
    expect(
      normalize({
        output: [{ type: "text", text: "structured" }],
        metadata: { exit: 17, output: "failed\n", truncated: false },
      }),
    ).toEqual({
      output: [{ type: "text", text: "structured" }],
      metadata: { exit: 17, output: "failed\n", truncated: false },
      stdout: "failed\n",
      exitCode: 17,
    });
  });

  it("does not replace shared ACP result shapes", () => {
    const rawOutput = {
      exit_code: 7,
      stdout: "stdout\n",
      stderr: "stderr\n",
      output_for_prompt: "prompt output\n",
      output: "OpenCode output\n",
      metadata: { exit: 0, output: "OpenCode metadata output\n" },
    };

    expect(normalize(rawOutput)).toEqual(rawOutput);
  });
});

describe("grok sub-agents", () => {
  it("leaves every other grok tool to the shared classifier", () => {
    expect(
      GROK_ACP_DIALECT.classifyToolCall?.(
        toolCall({
          title: "run_terminal_command",
          _meta: { "x.ai/tool": { name: "run_terminal_command" } },
        }),
      ),
    ).toBeUndefined();
  });
});

describe("cursor sub-agents", () => {
  it("acknowledges cursor/task and reports the sub-agent it names", () => {
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/task", {
        toolCallId: "call-1",
        description: "Read README first line",
        prompt: "Read the file README.md…",
        subagentType: { custom: { unspecified: {} } },
        model: "default",
        agentId: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
        durationMs: 4764,
      }),
    ).toEqual({
      result: {},
      delegation: {
        toolCallId: "call-1",
        childRef: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
        label: "Read README first line",
        detail: "model default",
      },
    });
  });

  it("still acknowledges a cursor/task it cannot read, and claims nothing else", () => {
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/task", { nope: true }),
    ).toEqual({ result: {} });
    expect(
      CURSOR_ACP_DIALECT.handleClientRequest?.("cursor/other", {}),
    ).toBeUndefined();
  });
});

describe("grok dialect", () => {
  const identity = (meta: unknown) =>
    GROK_ACP_DIALECT.toolIdentity?.({
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      _meta: meta,
    } as Parameters<NonNullable<typeof GROK_ACP_DIALECT.toolIdentity>>[0]);

  it("reads the tool name and kind from x.ai/tool", () => {
    expect(
      identity({
        "x.ai/tool": {
          version: 1,
          name: "run_terminal_command",
          kind: "execute",
          namespace: "grok_build",
        },
      }),
    ).toEqual({ name: "run_terminal_command", kind: "execute" });
  });

  it("ignores a kind outside the ACP vocabulary and a missing _meta", () => {
    expect(
      identity({ "x.ai/tool": { name: "deploy_thing", kind: "deploy" } }),
    ).toEqual({ name: "deploy_thing" });
    expect(identity(undefined)).toBeUndefined();
    expect(identity({ "other.vendor/tool": { name: "x" } })).toBeUndefined();
  });
});

describe("grok session context _meta", () => {
  it("reads the current model's advertised window size", () => {
    expect(
      grokContextWindowSizeFromSessionModels({
        currentModelId: "grok-4.6",
        availableModels: [
          {
            modelId: "grok-4.6",
            name: "Grok 4.6",
            _meta: { totalContextTokens: 500_000 },
          },
          {
            modelId: "grok-4.5",
            name: "Grok 4.5",
            _meta: { totalContextTokens: 256_000 },
          },
        ],
      }),
    ).toBe(500_000);
  });

  it("skips a model without a window and ignores empty catalogs", () => {
    expect(
      grokContextWindowSizeFromSessionModels({
        currentModelId: "grok-4.6",
        availableModels: [
          { modelId: "grok-4.6", name: "Grok 4.6" },
          {
            modelId: "grok-4.5",
            name: "Grok 4.5",
            _meta: { totalContextTokens: 256_000 },
          },
        ],
      }),
    ).toBe(256_000);
    expect(grokContextWindowSizeFromSessionModels(undefined)).toBeUndefined();
    expect(
      grokContextWindowSizeFromSessionModels({ availableModels: [] }),
    ).toBeUndefined();
  });

  it("prefers prompt usage inputTokens for the occupied window", () => {
    expect(
      grokContextUsageFromPromptResult({
        stopReason: "end_turn",
        _meta: {
          totalTokens: 17_538,
          inputTokens: 17_504,
          usage: { inputTokens: 17_504, totalTokens: 17_531 },
        },
      }),
    ).toEqual({ used: 17_504 });
    expect(
      grokContextUsageFromPromptResult({
        stopReason: "end_turn",
        _meta: { totalTokens: 12 },
      }),
    ).toEqual({ used: 12 });
    expect(
      grokContextUsageFromPromptResult({ stopReason: "end_turn" }),
    ).toBeUndefined();
  });
});

describe("antigravity dialect", () => {
  it("resolves agy commands and explicit antigravity dialect", () => {
    expect(
      resolveAcpDialect({ command: "/Users/developer/.local/bin/agy" }),
    ).toBe(ANTIGRAVITY_ACP_DIALECT);
    expect(
      resolveAcpDialect({ dialectId: "antigravity", command: "wrapper" }),
    ).toBe(ANTIGRAVITY_ACP_DIALECT);
  });

  it("matches complete Antigravity 503 capacity banners only", () => {
    expect(
      isAntigravityCapacityBanner(
        "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-high on the server)",
      ),
    ).toBe(true);
    expect(
      isAntigravityCapacityBanner(
        "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-high on the server) is an example warning.",
      ),
    ).toBe(false);
  });
});

describe("ANTIGRAVITY_ACP_DIALECT.classifyStandaloneReply", () => {
  const nowMs = 1_700_000_000_000;

  it.each([
    ["Individual quota reached. Resets in 3h.", 3 * 3_600_000],
    [
      "Individual quota reached for gemini-2.5-pro. Resets in 3h20m",
      (3 * 60 + 20) * 60_000,
    ],
    [
      "Individual quota reached \u2014 Resets in 2h 15m 30s",
      ((2 * 60 + 15) * 60 + 30) * 1_000,
    ],
    ["Individual quota reached\nResets in 1d 2h", 26 * 3_600_000],
    ["Individual quota reached, resets in 45m", 45 * 60_000],
    ["Individual quota reached. Resets in 30s.", 30_000],
    ["⚠️ Individual quota reached. Resets in 30s.", 30_000],
    ["Individual quota reached. Resets in 1.5h.", 1.5 * 3_600_000],
    [
      "Individual quota reached. Resets in 3 hours, 10 minutes.",
      (3 * 60 + 10) * 60_000,
    ],
  ])("parses %s", (reply, expectedOffsetMs) => {
    const classified = ANTIGRAVITY_ACP_DIALECT.classifyStandaloneReply?.(
      reply,
      nowMs,
    );

    expect(classified).toEqual({
      message: "Individual quota reached",
      detail: reply,
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: null,
      },
      rateLimits: {
        providerId: "antigravity",
        status: "blocked",
        kind: "subscription-window",
        windows: [
          {
            providerKey: "individual_quota",
            label: "Individual quota",
            status: "blocked",
            resetsAtMs: nowMs + expectedOffsetMs,
          },
        ],
        reachedReason: "rate_limit_reached",
        overageStatus: null,
        overageReason: null,
      },
    });
  });

  it("ignores prose, quotes, code fences, and multi-paragraph replies", () => {
    for (const reply of [
      "",
      "Individual quota reached means your quota is used up.",
      'Antigravity returned "Individual quota reached. Resets in 3h."',
      "> Individual quota reached. Resets in 3h.",
      "```text\nIndividual quota reached. Resets in 3h.\n```",
      "Individual quota reached. Resets in 3h.\n\nHere is what to do next.",
    ]) {
      expect(
        ANTIGRAVITY_ACP_DIALECT.classifyStandaloneReply?.(reply, nowMs),
      ).toBeUndefined();
    }
  });
});

describe("classifyAntigravityErrorText", () => {
  const nowMs = 1_700_000_000_000;

  it("classifies gRPC status banners including 404, 429, 400, 401, 403, 500, and 504", () => {
    expect(
      classifyAntigravityErrorText(
        "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toEqual({
      message: "Provider entity not found",
      detail: "⚠ NOT_FOUND (code 404): Requested entity was not found.",
      errorInfo: {
        category: "unknown",
        providerCode: "NOT_FOUND",
        httpStatusCode: 404,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toEqual({
      message: "Provider rate limit reached",
      detail:
        "⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).",
      errorInfo: {
        category: "rate-limit",
        providerCode: "RESOURCE_EXHAUSTED",
        httpStatusCode: 429,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider rejected request",
      detail:
        "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
      errorInfo: {
        category: "bad-request",
        providerCode: "INVALID_ARGUMENT",
        httpStatusCode: 400,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ INVALID_ARGUMENT (code 400): Input token count exceeds the maximum number of tokens allowed.",
        nowMs,
      ),
    ).toEqual({
      message: "Context window exceeded",
      detail:
        "⚠ INVALID_ARGUMENT (code 400): Input token count exceeds the maximum number of tokens allowed.",
      errorInfo: {
        category: "context-window-exceeded",
        providerCode: "INVALID_ARGUMENT",
        httpStatusCode: 400,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider authorization failed",
      detail:
        "⚠ UNAUTHENTICATED (code 401): Request had invalid authentication credentials.",
      errorInfo: {
        category: "unauthorized",
        providerCode: "UNAUTHENTICATED",
        httpStatusCode: 401,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ PERMISSION_DENIED (code 403): The caller does not have permission.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider authorization failed",
      detail:
        "⚠ PERMISSION_DENIED (code 403): The caller does not have permission.",
      errorInfo: {
        category: "unauthorized",
        providerCode: "PERMISSION_DENIED",
        httpStatusCode: 403,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ INTERNAL (code 500): Internal error encountered.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider internal error",
      detail: "⚠ INTERNAL (code 500): Internal error encountered.",
      errorInfo: {
        category: "internal",
        providerCode: "INTERNAL",
        httpStatusCode: 500,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ DEADLINE_EXCEEDED (code 504): Deadline expired before operation could complete.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider connection failed",
      detail:
        "⚠ DEADLINE_EXCEEDED (code 504): Deadline expired before operation could complete.",
      errorInfo: {
        category: "connection-failed",
        providerCode: "DEADLINE_EXCEEDED",
        httpStatusCode: 504,
      },
    });
  });

  it("classifies 429 individual quota notices with resetsAtMs and enforces requireWarningPrefix on bare quota text", () => {
    const wrappedQuota =
      "⚠ RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 98h59m59s.";

    expect(
      classifyAntigravityErrorText(wrappedQuota, nowMs, {
        requireWarningPrefix: true,
      }),
    ).toEqual({
      message: "Individual quota reached",
      detail: wrappedQuota,
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: 429,
      },
      rateLimits: {
        providerId: "antigravity",
        status: "blocked",
        kind: "subscription-window",
        windows: [
          {
            providerKey: "individual_quota",
            label: "Individual quota",
            status: "blocked",
            resetsAtMs: nowMs + ((98 * 60 + 59) * 60 + 59) * 1_000,
          },
        ],
        reachedReason: "rate_limit_reached",
        overageStatus: null,
        overageReason: null,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "Individual quota reached. Resets in 3h.",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toBeUndefined();

    expect(
      classifyAntigravityErrorText(
        "⚠ Individual quota reached. Resets in 3h.",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toMatchObject({
      errorInfo: {
        category: "rate-limit",
        providerCode: "individual_quota_reached",
        httpStatusCode: null,
      },
    });
  });

  it("classifies network, traffic, auth, discarded response, and Go executor wrapper banners", () => {
    expect(
      classifyAntigravityErrorText(
        "⚠ There was a network issue connecting to the server, please try again.",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toEqual({
      message: "Provider connection failed",
      detail:
        "⚠ There was a network issue connecting to the server, please try again.",
      errorInfo: {
        category: "connection-failed",
        providerCode: "network_error",
        httpStatusCode: null,
      },
    });

    expect(
      classifyAntigravityErrorText(
        'request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host',
        nowMs,
      ),
    ).toMatchObject({
      message: "Provider connection failed",
      errorInfo: {
        category: "connection-failed",
        providerCode: "network_error",
        httpStatusCode: null,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ Our servers are experiencing high traffic right now, please try again in a minute.",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toEqual({
      message: "Provider overloaded",
      detail:
        "⚠ Our servers are experiencing high traffic right now, please try again in a minute.",
      errorInfo: {
        category: "overloaded",
        providerCode: "UNAVAILABLE",
        httpStatusCode: 503,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-high on the server)",
        nowMs,
        { requireWarningPrefix: true },
      ),
    ).toMatchObject({
      message: "Provider overloaded",
      errorInfo: {
        category: "overloaded",
        providerCode: "UNAVAILABLE",
        httpStatusCode: 503,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ You are not logged into Antigravity.",
        nowMs,
      ),
    ).toEqual({
      message: "Provider authorization failed",
      detail: "⚠ You are not logged into Antigravity.",
      errorInfo: {
        category: "unauthorized",
        providerCode: "unauthenticated",
        httpStatusCode: 401,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "⚠ A response attempt was discarded due to an unspecified provider stop reason",
        nowMs,
      ),
    ).toEqual({
      message: "Provider internal error",
      detail:
        "⚠ A response attempt was discarded due to an unspecified provider stop reason",
      errorInfo: {
        category: "internal",
        providerCode: "response_discarded",
        httpStatusCode: null,
      },
    });

    expect(
      classifyAntigravityErrorText(
        "agent executor error: generating and executing: transport error (NotFound, HTTP 404): Requested entity was not found.: NOT_FOUND (code 404): Requested entity was not found.",
        nowMs,
      ),
    ).toMatchObject({
      message: "Provider entity not found",
      errorInfo: {
        category: "unknown",
        providerCode: "NOT_FOUND",
        httpStatusCode: 404,
      },
    });
  });

  it("rejects ordinary warnings, embedded quotes, unknown status codes, fences, blockquotes, and multi-paragraph prose", () => {
    for (const candidate of [
      "⚠ Be careful before deleting this branch.",
      "I saw ⚠ NOT_FOUND (code 404): Requested entity was not found. in the logs.",
      "⚠ FAKE_STATUS (code 999): something",
      "```text\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n```",
      "> ⚠ NOT_FOUND (code 404): Requested entity was not found.",
      "⚠ NOT_FOUND (code 404): Requested entity was not found.\n\nNext steps:",
    ]) {
      expect(classifyAntigravityErrorText(candidate, nowMs)).toBeUndefined();
    }
  });
});
