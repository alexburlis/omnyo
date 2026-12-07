import { describe, expect, it, vi } from "vitest";
import {
  buildMcpElicitationResult,
  normalizeMcpElicitation,
  normalizeMcpForm,
  parseMcpElicitation,
  validateMcpFormContent,
  type McpElicitationRequest,
} from "../internal/mcp-elicitation.js";
import {
  canonicalMcpUrlElicitationKey,
  createMcpUrlElicitationCoordinator,
} from "../internal/mcp-elicitation-coordinator.js";

const schema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 20, default: "Reader" },
    count: { type: "integer", minimum: 0, maximum: 10, default: 0 },
    price: { type: "number", minimum: 0.5, maximum: 3.5 },
    subscribed: { type: "boolean", default: false },
    color: {
      type: "string",
      enum: ["red", "blue"],
      enumNames: ["Red", "Blue"],
      default: "red",
    },
    size: {
      type: "string",
      oneOf: [
        { const: "s", title: "Small" },
        { const: "l", title: "Large" },
      ],
    },
    tags: {
      type: "array",
      items: { type: "string", enum: ["a", "b"] },
      minItems: 1,
      maxItems: 2,
      default: ["a"],
    },
    regions: {
      type: "array",
      items: {
        anyOf: [
          { const: "us", title: "United States" },
          { const: "id", title: "Indonesia" },
        ],
      },
    },
  },
  required: ["name", "count", "subscribed", "color", "tags"],
};

const fields = normalizeMcpForm(schema);

const valid = {
  name: "Reader",
  count: 0,
  subscribed: false,
  color: "red",
  tags: ["a"],
};

const request: McpElicitationRequest = {
  serverName: "survey",
  message: "Tell us your preferences",
  mode: "form",
  requestedSchema: schema,
};

describe("MCP form normalization and validation", () => {
  it("normalizes every native flat field variant and preserves false and zero defaults", () => {
    expect(fields.map((field) => field.kind)).toEqual([
      "string",
      "integer",
      "number",
      "boolean",
      "enum",
      "enum",
      "multi_enum",
      "multi_enum",
    ]);
    expect(fields.find((field) => field.name === "count")).toMatchObject({
      defaultValue: 0,
      required: true,
    });
    expect(fields.find((field) => field.name === "subscribed")).toMatchObject({
      defaultValue: false,
      required: true,
    });
    expect(fields.find((field) => field.name === "size")).toMatchObject({
      options: [
        { value: "s", label: "Small" },
        { value: "l", label: "Large" },
      ],
      defaultValue: null,
      description: null,
      required: false,
    });
    expect(fields.find((field) => field.name === "regions")).toMatchObject({
      options: [
        { value: "us", label: "United States" },
        { value: "id", label: "Indonesia" },
      ],
      minItems: null,
      maxItems: null,
    });
    expect(validateMcpFormContent(fields, valid)).toEqual({
      success: true,
      data: valid,
    });
  });

  it("validates required presence without filling absent defaults or coercing values", () => {
    expect(validateMcpFormContent(fields, {})).toMatchObject({
      success: false,
      errors: {
        count: "This field is required.",
        subscribed: "This field is required.",
      },
      formError: null,
    });
    expect(
      validateMcpFormContent(fields, { ...valid, count: "0" }),
    ).toMatchObject({
      success: false,
      errors: { count: "Enter a finite number." },
    });
    expect(
      validateMcpFormContent(fields, { ...valid, subscribed: "false" }),
    ).toMatchObject({
      success: false,
      errors: { subscribed: "Choose Yes or No." },
    });
  });

  it.each([
    ["name", "", "at least 1"],
    ["name", "x".repeat(21), "at most 20"],
    ["count", 1.5, "whole number"],
    ["count", -1, "at least 0"],
    ["price", 4, "at most 3.5"],
    ["color", "green", "offered options"],
    ["size", "m", "offered options"],
    ["tags", [], "at least 1"],
    ["tags", ["a", "b", "a"], "only once"],
    ["tags", ["unknown"], "offered options"],
  ])("checks %s value %j", (name, value, error) => {
    const parsed = validateMcpFormContent(fields, {
      ...valid,
      [String(name)]: value,
    });

    expect(parsed.success).toBe(false);

    if (!parsed.success) expect(parsed.errors[String(name)]).toContain(error);
  });

  it("does not count duplicate selections toward the minimum", () => {
    const selected = normalizeMcpForm({
      type: "object",
      properties: {
        tags: {
          type: "array",
          minItems: 2,
          items: { type: "string", enum: ["a", "b"] },
        },
      },
    });

    expect(
      validateMcpFormContent(selected, { tags: ["a", "a"] }),
    ).toMatchObject({
      success: false,
      errors: { tags: "Choose each option only once." },
    });
  });

  it.each([
    ["email", "reader@example.com", "not-email"],
    ["uri", "urn:example:reader", "not a URI"],
    ["date", "2024-02-29", "2025-02-29"],
    ["date-time", "2026-09-04T12:30:00+01:00", "2026-09-04T12:30:00"],
  ])("validates %s format", (format, accepted, rejected) => {
    const formatted = normalizeMcpForm({
      type: "object",
      properties: { value: { type: "string", format } },
    });

    expect(validateMcpFormContent(formatted, { value: accepted }).success).toBe(
      true,
    );
    expect(validateMcpFormContent(formatted, { value: rejected }).success).toBe(
      false,
    );
  });

  it("counts Unicode characters rather than UTF-16 units", () => {
    const text = normalizeMcpForm({
      type: "object",
      properties: { value: { type: "string", maxLength: 1 } },
    });

    expect(validateMcpFormContent(text, { value: "😀" }).success).toBe(true);
  });

  it("keeps empty and inherited property names distinct from form-wide errors", () => {
    const named = normalizeMcpForm({
      type: "object",
      properties: Object.fromEntries([
        ["", { type: "boolean" }],
        ["constructor", { type: "string" }],
      ]),
      required: ["", "constructor"],
    });

    expect(validateMcpFormContent(named, {})).toEqual({
      success: false,
      errors: Object.fromEntries([
        ["", "This field is required."],
        ["constructor", "This field is required."],
      ]),
      formError: null,
    });

    const content = Object.fromEntries([
      ["", false],
      ["constructor", "own value"],
    ]);

    expect(validateMcpFormContent(named, content)).toEqual({
      success: true,
      data: content,
    });
    expect(
      validateMcpFormContent(named, { ...content, extra: true }),
    ).toMatchObject({
      success: false,
      errors: {},
      formError: expect.any(String),
    });
  });

  it("rejects prototype keys instead of silently dropping them", () => {
    expect(() =>
      normalizeMcpForm({
        type: "object",
        properties: Object.fromEntries([["__proto__", { type: "string" }]]),
      }),
    ).toThrow(/__proto__/);
    expect(
      validateMcpFormContent([], Object.fromEntries([["__proto__", "value"]]))
        .success,
    ).toBe(false);
  });

  it.each([
    {
      type: "object",
      properties: { nested: { type: "object", properties: {} } },
    },
    {
      type: "object",
      properties: { password: { type: "string", format: "password" } },
    },
    {
      type: "object",
      properties: { count: { type: "number", minimum: 10, maximum: 1 } },
    },
    {
      type: "object",
      properties: { enabled: { type: "boolean", default: "false" } },
    },
    {
      type: "object",
      properties: { choice: { type: "string", enum: ["a"], default: "b" } },
    },
    {
      type: "object",
      properties: {
        choice: { type: "string", enum: ["a", "b"], enumNames: ["A"] },
      },
    },
    { type: "object", properties: {}, required: ["missing"] },
    {
      type: "object",
      properties: {
        tags: {
          type: "array",
          minItems: 2,
          items: { type: "string", enum: ["a"] },
        },
      },
    },
  ])("rejects unrepresentable schema %j", (requestedSchema) => {
    const result = normalizeMcpElicitation({
      ...request,
      requestedSchema,
    });

    expect(result.kind).toBe("unsupported");
    expect(() =>
      buildMcpElicitationResult(result, {
        action: "accept",
        content: {},
      }),
    ).toThrow(/only be declined or cancelled/);
  });
});

describe("general elicitation modes", () => {
  it("answers a form request and rejects invalid values", () => {
    const result = normalizeMcpElicitation(request);

    expect(result).toMatchObject({
      kind: "form",
      serverName: "survey",
      message: request.message,
    });
    expect(parseMcpElicitation(result)).toEqual(result);
    expect(parseMcpElicitation({ kind: "unknown" })).toBeNull();
    expect(
      buildMcpElicitationResult(result, {
        action: "accept",
        content: valid,
      }),
    ).toEqual({ action: "accept", content: valid });
    expect(() =>
      buildMcpElicitationResult(result, {
        action: "accept",
        content: { ...valid, count: 11 },
      }),
    ).toThrow(/count/);
    expect(() =>
      buildMcpElicitationResult(result, {
        action: "accept",
      }),
    ).toThrow(/form values/);
  });

  it("preserves URL identity and produces acceptance without local form data", () => {
    const result = normalizeMcpElicitation({
      ...request,
      mode: "url",
      url: "https://example.com/consent",
      elicitationId: "consent-1",
    });

    expect(result).toEqual({
      kind: "url",
      serverName: "survey",
      message: request.message,
      url: "https://example.com/consent",
      elicitationId: "consent-1",
    });
    expect(buildMcpElicitationResult(result, { action: "accept" })).toEqual({
      action: "accept",
      content: null,
    });
    expect(() =>
      buildMcpElicitationResult(result, {
        action: "accept",
        content: {},
      }),
    ).toThrow(/does not include/);
  });

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://example.com",
    "not a URL",
  ])("does not expose unsafe URL %s", (url) => {
    expect(
      normalizeMcpElicitation({
        ...request,
        mode: "url",
        url,
        elicitationId: "consent-1",
      }),
    ).toMatchObject({
      kind: "unsupported",
      reason: expect.not.stringContaining("invalid_format"),
    });
  });

  it("keeps future modes visible with decline and cancel", () => {
    const result = normalizeMcpElicitation({
      ...request,
      mode: "future-mode",
    });

    expect(result).toMatchObject({
      kind: "unsupported",
      nativeMode: "future-mode",
    });
    expect(buildMcpElicitationResult(result, { action: "decline" })).toEqual({
      action: "decline",
    });
    expect(buildMcpElicitationResult(result, { action: "cancel" })).toEqual({
      action: "cancel",
    });
  });
});

describe("MCP URL elicitation coordinator", () => {
  type TestResponse = { action: "accept" | "decline" | "cancel" };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;

    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    return { promise, resolve, reject };
  }

  it("canonicalizes URLs without fragments per scope and server", () => {
    expect(
      canonicalMcpUrlElicitationKey({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "HTTPS://ChatGPT.com/apps/gameslike/app_1#step-1",
      }),
    ).toBe(
      canonicalMcpUrlElicitationKey({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/app_1#step-2",
      }),
    );

    expect(
      canonicalMcpUrlElicitationKey({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/app_1",
      }),
    ).not.toBe(
      canonicalMcpUrlElicitationKey({
        scopeKey: "turn:1",
        serverName: "other_server",
        url: "https://chatgpt.com/apps/gameslike/app_1",
      }),
    );
  });

  it("coalesces concurrent identical URL prompts into one prompt and fans out the answer", async () => {
    const coordinator = createMcpUrlElicitationCoordinator<TestResponse>();
    const pending = deferred<TestResponse>();
    const requestPrompt = vi.fn(() => pending.promise);
    const onCoalesced = vi.fn();

    const p1 = coordinator.dispatch({
      scopeKey: "turn:1",
      serverName: "codex_apps",
      url: "https://chatgpt.com/apps/gameslike/1#a",
      requestPrompt,
      buildDecline: () => ({ action: "decline" }),
      classifyResponse: (r) => r.action,
      onCoalesced,
    });

    const p2 = coordinator.dispatch({
      scopeKey: "turn:1",
      serverName: "codex_apps",
      url: "https://chatgpt.com/apps/gameslike/1#b",
      requestPrompt,
      buildDecline: () => ({ action: "decline" }),
      classifyResponse: (r) => r.action,
      onCoalesced,
    });

    const p3 = coordinator.dispatch({
      scopeKey: "turn:1",
      serverName: "codex_apps",
      url: "https://chatgpt.com/apps/gameslike/1",
      requestPrompt,
      buildDecline: () => ({ action: "decline" }),
      classifyResponse: (r) => r.action,
      onCoalesced,
    });

    expect(requestPrompt).toHaveBeenCalledTimes(1);
    expect(onCoalesced.mock.calls).toEqual([[2], [3]]);

    pending.resolve({ action: "accept" });
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual([
      { action: "accept" },
      { action: "accept" },
      { action: "accept" },
    ]);
  });

  it("short-circuits retries after decline in the same scope and resets on clearScope", async () => {
    const coordinator = createMcpUrlElicitationCoordinator<TestResponse>();

    const requestPrompt = vi
      .fn<() => Promise<TestResponse>>()
      .mockResolvedValueOnce({ action: "decline" })
      .mockResolvedValueOnce({ action: "accept" });

    const onShortCircuited = vi.fn();

    const first = await coordinator.dispatch({
      scopeKey: "turn:1",
      serverName: "codex_apps",
      url: "https://chatgpt.com/apps/gameslike/1",
      requestPrompt,
      buildDecline: () => ({ action: "decline" }),
      classifyResponse: (r) => r.action,
      onShortCircuited,
    });

    expect(first).toEqual({ action: "decline" });

    const retry = await coordinator.dispatch({
      scopeKey: "turn:1",
      serverName: "codex_apps",
      url: "https://chatgpt.com/apps/gameslike/1",
      requestPrompt,
      buildDecline: () => ({ action: "decline" }),
      classifyResponse: (r) => r.action,
      onShortCircuited,
    });

    expect(retry).toEqual({ action: "decline" });
    expect(requestPrompt).toHaveBeenCalledTimes(1);
    expect(onShortCircuited).toHaveBeenCalledWith("declined-in-scope");

    await expect(
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "other_server",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
      }),
    ).resolves.toEqual({ action: "accept" });
    expect(requestPrompt).toHaveBeenCalledTimes(2);

    coordinator.clearScope("turn:1");
    requestPrompt.mockResolvedValueOnce({ action: "accept" });
    await expect(
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
      }),
    ).resolves.toEqual({ action: "accept" });
    expect(requestPrompt).toHaveBeenCalledTimes(3);
  });

  it("does not latch on cancel or transport errors", async () => {
    const coordinator = createMcpUrlElicitationCoordinator<TestResponse>();

    const requestPrompt = vi
      .fn<() => Promise<TestResponse>>()
      .mockResolvedValueOnce({ action: "cancel" })
      .mockRejectedValueOnce(new Error("transient"))
      .mockResolvedValueOnce({ action: "accept" });

    await expect(
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
      }),
    ).resolves.toEqual({ action: "cancel" });

    await expect(
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
      }),
    ).rejects.toThrow("transient");

    await expect(
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
      }),
    ).resolves.toEqual({ action: "accept" });
    expect(requestPrompt).toHaveBeenCalledTimes(3);
  });

  it("auto-declines and latches once maxAcceptAttemptsPerScope is reached", async () => {
    const coordinator = createMcpUrlElicitationCoordinator<TestResponse>({
      maxAcceptAttemptsPerScope: 2,
    });

    const requestPrompt = vi.fn(async (): Promise<TestResponse> => ({
      action: "accept",
    }));

    const onShortCircuited = vi.fn();

    const run = () =>
      coordinator.dispatch({
        scopeKey: "turn:1",
        serverName: "codex_apps",
        url: "https://chatgpt.com/apps/gameslike/1",
        requestPrompt,
        buildDecline: () => ({ action: "decline" }),
        classifyResponse: (r) => r.action,
        onShortCircuited,
      });

    expect(await run()).toEqual({ action: "accept" });
    expect(await run()).toEqual({ action: "accept" });
    expect(await run()).toEqual({ action: "decline" });
    expect(await run()).toEqual({ action: "decline" });
    expect(requestPrompt).toHaveBeenCalledTimes(2);
    expect(onShortCircuited.mock.calls).toEqual([
      ["accept-limit-reached"],
      ["declined-in-scope"],
    ]);
  });
});
