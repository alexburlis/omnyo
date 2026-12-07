import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  BRIDGE_INBOUND_REQUEST_METHODS,
  BRIDGE_JSON_RPC_ERRORS,
  interactionRequestPayloadSchema,
  type JsonValue,
} from "@omnyo/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@omnyo/plugin-sdk/provider-bridge/testing";
import computerUseElicitation from "../fixtures/computer-use-elicitation.json";
import mcpToolApprovalElicitation from "../fixtures/mcp-tool-approval-elicitation.json";
import { CODEX_MCP_ELICITATION_KIND } from "../mcp-elicitation-permission.js";
import { handleLine } from "./bridge.js";

vi.mock("../native-application-icon.js", () => ({
  resolveNativeApplicationIconDataUrl: vi
    .fn()
    .mockResolvedValue("data:image/png;base64,aWNvbg=="),
}));

const interactionRequestParamsSchema = z.object({
  providerThreadId: z.string().min(1),
  threadId: z.string().min(1).optional(),
  turnId: z.union([z.string().min(1), z.null()]),
  payload: z.union(interactionRequestPayloadSchema.options),
});

const fakeAppServerPath = fileURLToPath(
  new URL("./fake-codex-app-server.mjs", import.meta.url),
);

const sessionOptions = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
} as const;

const threadStartResultSchema = z.object({ providerThreadId: z.string() });

const nativeResponseEnvelopeSchema = z.union([
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.string(),
    result: z.object({
      action: z.enum(["accept", "decline", "cancel"]),
      content: z.union([
        z.record(
          z.string(),
          z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
        ),
        z.null(),
      ]),
      _meta: z.union([
        z.object({ persist: z.enum(["session", "always"]) }),
        z.null(),
      ]),
    }),
  }),
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.string(),
    error: z.object({ code: z.number(), message: z.string() }),
  }),
]);

interface ScriptedElicitationRequest {
  method: string;
  id: number;
  params: Record<string, JsonValue>;
}

const formElicitation = {
  method: "mcpServer/elicitation/request",
  id: 0,
  params: {
    threadId: "form-native-thread",
    turnId: null,
    serverName: "deployment-survey",
    mode: "form",
    message: "Configure the deployment",
    requestedSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          title: "Project",
          description: "Deployment project name",
          minLength: 2,
          maxLength: 20,
        },
        retries: {
          type: "integer",
          title: "Retries",
          default: 3,
          minimum: 1,
          maximum: 5,
        },
        notify: {
          type: "boolean",
          title: "Send notification",
          default: true,
        },
      },
      required: ["project", "retries"],
    },
  },
} satisfies ScriptedElicitationRequest;

const urlElicitation = {
  method: "mcpServer/elicitation/request",
  id: 0,
  params: {
    threadId: "url-native-thread",
    turnId: null,
    serverName: "account-setup",
    mode: "url",
    message: "Connect your account",
    url: "https://example.com/connect",
    elicitationId: "connect-account-1",
  },
} satisfies ScriptedElicitationRequest;

const unsupportedElicitation = {
  method: "mcpServer/elicitation/request",
  id: 0,
  params: {
    threadId: "unsupported-native-thread",
    turnId: null,
    serverName: "nested-form-server",
    mode: "form",
    message: "Configure nested settings",
    requestedSchema: {
      type: "object",
      properties: {
        settings: {
          type: "object",
          properties: { enabled: { type: "boolean" } },
        },
      },
    },
  },
} satisfies ScriptedElicitationRequest;

const validCases = [
  {
    name: "accepts for the session",
    answer: { action: "accept", persist: "session" },
    nativeResponse: {
      action: "accept",
      content: {},
      _meta: { persist: "session" },
    },
  },
  {
    name: "accepts permanently",
    answer: { action: "accept", persist: "always" },
    nativeResponse: {
      action: "accept",
      content: {},
      _meta: { persist: "always" },
    },
  },
  {
    name: "declines",
    answer: { action: "decline" },
    nativeResponse: { action: "decline", content: null, _meta: null },
  },
  {
    name: "cancels",
    answer: { action: "cancel" },
    nativeResponse: { action: "cancel", content: null, _meta: null },
  },
] as const;

async function waitForInteractionRequest(
  harness: ReturnType<typeof createBridgeJsonRpcTestHarness>,
) {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    const request = harness.messages.find(
      (message) =>
        message.method === BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest &&
        message.id !== undefined,
    );

    if (request !== undefined) {
      return request;
    }

    await harness.flushWork();
  }

  throw new Error(
    `Timed out waiting for the Computer Use elicitation: ${JSON.stringify(harness.messages)}`,
  );
}

async function runElicitation(args: {
  answer: JsonValue;
  request: ScriptedElicitationRequest;
  runtimeError?: string;
}) {
  const tempDir = mkdtempSync(join(tmpdir(), "omnyo-codex-elicitation-"));
  const scriptPath = join(tempDir, "script.json");
  const responseLogPath = join(tempDir, "outbound-responses.jsonl");
  const threadId = `thr_codex_elicitation_${Date.now()}`;
  const startRequestId = `start-${threadId}`;
  const turnRequestId = `turn-${threadId}`;
  const stopRequestId = `stop-${threadId}`;
  writeFileSync(
    scriptPath,
    JSON.stringify({
      responseLogPath,
      turns: [[{ kind: "request", ...args.request }]],
    }),
  );
  vi.stubEnv("OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND", process.execPath);
  vi.stubEnv(
    "OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS",
    JSON.stringify([fakeAppServerPath, scriptPath]),
  );
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  let providerThreadId = "";

  try {
    harness.sendRequest(startRequestId, "thread/start", {
      threadId,
      cwd: tempDir,
      instructionMode: "append",
      options: { ...sessionOptions },
    });
    const startResponse = await harness.waitForResponse(startRequestId);
    providerThreadId = threadStartResultSchema.parse(
      startResponse.result,
    ).providerThreadId;

    harness.sendRequest(turnRequestId, "turn/start", {
      threadId,
      providerThreadId,
      input: [{ type: "text", text: "open Calculator", mentions: [] }],
      clientRequestId: "creq_23456789ab",
      options: { ...sessionOptions },
    });
    const request = await waitForInteractionRequest(harness);
    const params = interactionRequestParamsSchema.parse(request.params);
    handleLine(
      JSON.stringify(
        args.runtimeError === undefined
          ? {
              jsonrpc: "2.0",
              id: request.id,
              result: { kind: "request_answer", value: args.answer },
            }
          : {
              jsonrpc: "2.0",
              id: request.id,
              error: { code: -32000, message: args.runtimeError },
            },
      ),
    );
    await harness.waitForResponse(turnRequestId);

    return {
      interaction: params,
      nativeResponse: nativeResponseEnvelopeSchema.parse(
        JSON.parse(readFileSync(responseLogPath, "utf8").trim()),
      ),
    };
  } finally {
    if (providerThreadId !== "") {
      harness.sendRequest(stopRequestId, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "release",
        activeTurnId: null,
      });
      await harness.waitForResponse(stopRequestId).catch(() => undefined);
    }

    harness.restore();
    vi.unstubAllEnvs();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

it.sequential.each(validCases)(
  "round-trips a Computer Use answer that $name",
  async (testCase) => {
    const { interaction, nativeResponse } = await runElicitation({
      request: computerUseElicitation,
      answer: testCase.answer,
    });

    expect(interaction).toMatchObject({
      turnId: null,
    });
    expect(interaction.payload).toEqual({
      kind: CODEX_MCP_ELICITATION_KIND,
      title: "Allow Codex to use Calculator?",
      data: {
        kind: "computer_use",
        serverName: "cua_repl",
        app: {
          id: "com.apple.calculator",
          name: "Calculator",
          iconDataUrl: "data:image/png;base64,aWNvbg==",
        },
        message: computerUseElicitation.params.message,
        scopes: ["session", "always"],
        warning: null,
        riskLevel: "low",
      },
    });
    expect(nativeResponse).toEqual({
      jsonrpc: "2.0",
      id: "fx-req-1",
      result: testCase.nativeResponse,
    });
  },
  30_000,
);

it.sequential("rejects an invalid Computer Use answer without granting access", async () => {
  const { nativeResponse: response } = await runElicitation({
    request: computerUseElicitation,
    answer: { action: "accept" },
  });

  if (!("error" in response)) {
    throw new Error(
      `Expected native rejection, received ${JSON.stringify(response)}`,
    );
  }

  expect(response.error).toEqual({
    code: BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
    message: expect.stringContaining("Computer Use permission requires"),
  });
}, 30_000);

it.sequential("round-trips a validated generic form response", async () => {
  const { interaction, nativeResponse } = await runElicitation({
    request: formElicitation,
    answer: {
      action: "accept",
      content: { project: "omnyo", retries: 4, notify: false },
    },
  });

  expect(interaction.payload).toEqual({
    kind: CODEX_MCP_ELICITATION_KIND,
    title: formElicitation.params.message,
    data: {
      kind: "form",
      serverName: "deployment-survey",
      message: "Configure the deployment",
      fields: [
        {
          kind: "string",
          name: "project",
          title: "Project",
          description: "Deployment project name",
          required: true,
          defaultValue: null,
          minLength: 2,
          maxLength: 20,
          format: null,
        },
        {
          kind: "integer",
          name: "retries",
          title: "Retries",
          description: null,
          required: true,
          defaultValue: 3,
          minimum: 1,
          maximum: 5,
        },
        {
          kind: "boolean",
          name: "notify",
          title: "Send notification",
          description: null,
          required: false,
          defaultValue: true,
        },
      ],
    },
  });
  expect(nativeResponse).toEqual({
    jsonrpc: "2.0",
    id: "fx-req-1",
    result: {
      action: "accept",
      content: { project: "omnyo", retries: 4, notify: false },
      _meta: null,
    },
  });
}, 30_000);

it.sequential("rejects generic form values outside the native constraints", async () => {
  const { nativeResponse } = await runElicitation({
    request: formElicitation,
    answer: {
      action: "accept",
      content: { project: "x", retries: 8, notify: false },
    },
  });

  if (!("error" in nativeResponse)) {
    throw new Error(
      `Expected native rejection, received ${JSON.stringify(nativeResponse)}`,
    );
  }

  expect(nativeResponse.error).toMatchObject({
    code: BRIDGE_JSON_RPC_ERRORS.BRIDGE_ERROR,
  });
}, 30_000);

it.sequential("round-trips URL acceptance without form content", async () => {
  const { interaction, nativeResponse } = await runElicitation({
    request: urlElicitation,
    answer: { action: "accept" },
  });

  expect(interaction.payload).toEqual({
    kind: CODEX_MCP_ELICITATION_KIND,
    title: urlElicitation.params.message,
    data: {
      kind: "url",
      serverName: "account-setup",
      message: "Connect your account",
      url: "https://example.com/connect",
      elicitationId: "connect-account-1",
    },
  });
  expect(nativeResponse).toEqual({
    jsonrpc: "2.0",
    id: "fx-req-1",
    result: { action: "accept", content: null, _meta: null },
  });
}, 30_000);

it.sequential("lets the user decline an unsupported elicitation", async () => {
  const { interaction, nativeResponse } = await runElicitation({
    request: unsupportedElicitation,
    answer: { action: "decline" },
  });

  expect(interaction.payload).toMatchObject({
    kind: CODEX_MCP_ELICITATION_KIND,
    title: unsupportedElicitation.params.message,
    data: {
      kind: "unsupported",
      serverName: "nested-form-server",
      message: "Configure nested settings",
      nativeMode: "form",
      reason: expect.any(String),
    },
  });
  expect(nativeResponse).toEqual({
    jsonrpc: "2.0",
    id: "fx-req-1",
    result: { action: "decline", content: null, _meta: null },
  });
}, 30_000);

it.sequential.each([
  ["a stopped turn", "Thread interrupted"],
  ["a disconnected runtime", "Runtime connection closed"],
])(
  "cancels the native elicitation after %s",
  async (_name, runtimeError) => {
    const { nativeResponse } = await runElicitation({
      request: formElicitation,
      answer: null,
      runtimeError,
    });

    expect(nativeResponse).toEqual({
      jsonrpc: "2.0",
      id: "fx-req-1",
      result: { action: "cancel", content: null, _meta: null },
    });
  },
  30_000,
);

it.sequential.each([
  [{ action: "accept" }, { action: "accept", content: {}, _meta: null }],
  [
    { action: "accept", persist: "session" },
    { action: "accept", content: {}, _meta: { persist: "session" } },
  ],
  [{ action: "decline" }, { action: "decline", content: null, _meta: null }],
])(
  "round-trips an MCP tool-call approval answer %j",
  async (answer, native) => {
    const { interaction, nativeResponse } = await runElicitation({
      request: mcpToolApprovalElicitation,
      answer,
    });

    expect(interaction.payload).toMatchObject({
      kind: CODEX_MCP_ELICITATION_KIND,
      title: mcpToolApprovalElicitation.params.message,
      data: {
        kind: "tool_approval",
        serverName: "elicit_e2e",
        params: [
          { name: "force", label: "force", value: "true" },
          { name: "widget_id", label: "widget_id", value: "w-42" },
        ],
        scopes: ["session", "always"],
      },
    });
    expect(nativeResponse).toEqual({
      jsonrpc: "2.0",
      id: "fx-req-1",
      result: native,
    });
  },
  30_000,
);

function gamesLikeUrlElicitation(index: number, turnId: string | null = null) {
  return {
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "url-native-thread",
      turnId,
      serverName: "codex_apps",
      mode: "url",
      message:
        "Reconnect GamesLike on ChatGPT to restore access for this request.",
      url: "https://chatgpt.com/apps/gameslike/asdk_app_6ac3d9d9861c8191aa8c116a87d4f470",
      elicitationId: `codex_apps_auth_exec-${index}`,
    },
  };
}

function readOutboundResponses(responseLogPath: string) {
  return readFileSync(responseLogPath, "utf8")
    .trim()
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => nativeResponseEnvelopeSchema.parse(JSON.parse(line)));
}

async function runScriptedElicitationTurns(args: {
  turns: unknown[][];
  run: (ctx: {
    harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
    threadId: string;
    providerThreadId: string;
    responseLogPath: string;
    interactionRequests: () => Array<{ id: string | number; params: unknown }>;
    answerInteraction: (id: string | number, value: JsonValue) => void;
    startTurn: (requestId: string, text: string) => Promise<void>;
  }) => Promise<void>;
}) {
  const tempDir = mkdtempSync(join(tmpdir(), "omnyo-codex-elicitation-loop-"));
  const scriptPath = join(tempDir, "script.json");
  const responseLogPath = join(tempDir, "outbound-responses.jsonl");
  const threadId = `thr_codex_elicitation_loop_${Date.now()}`;
  const startRequestId = `start-${threadId}`;
  const stopRequestId = `stop-${threadId}`;

  writeFileSync(
    scriptPath,
    JSON.stringify({
      responseLogPath,
      turns: args.turns,
    }),
  );
  vi.stubEnv("OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND", process.execPath);
  vi.stubEnv(
    "OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS",
    JSON.stringify([fakeAppServerPath, scriptPath]),
  );
  const harness = createBridgeJsonRpcTestHarness(handleLine);
  let providerThreadId = "";

  try {
    harness.sendRequest(startRequestId, "thread/start", {
      threadId,
      cwd: tempDir,
      instructionMode: "append",
      options: { ...sessionOptions },
    });
    const startResponse = await harness.waitForResponse(startRequestId);
    providerThreadId = threadStartResultSchema.parse(
      startResponse.result,
    ).providerThreadId;

    const interactionRequests = () =>
      harness.messages.flatMap((message) =>
        message.method === BRIDGE_INBOUND_REQUEST_METHODS.interactionRequest &&
        message.id !== undefined
          ? [{ id: message.id, params: message.params }]
          : [],
      );

    const turnClientIds = [
      "creq_23456789ab",
      "creq_23456789ac",
      "creq_23456789ad",
      "creq_23456789ae",
    ] as const;

    let turnIndex = 0;

    await args.run({
      harness,
      threadId,
      providerThreadId,
      responseLogPath,
      interactionRequests,
      answerInteraction: (id, value) => {
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: { kind: "request_answer", value },
          }),
        );
      },
      startTurn: async (requestId, text) => {
        const clientRequestId =
          turnClientIds[turnIndex++] ??
          `creq_${String(turnIndex).padStart(10, "2")}`;

        harness.sendRequest(requestId, "turn/start", {
          threadId,
          providerThreadId,
          input: [{ type: "text", text, mentions: [] }],
          clientRequestId,
          options: { ...sessionOptions },
        });

        const response = await harness.waitForResponse(requestId);
        expect(response.error).toBeUndefined();
      },
    });
  } finally {
    if (providerThreadId !== "") {
      harness.sendRequest(stopRequestId, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "release",
        activeTurnId: null,
      });
      await harness.waitForResponse(stopRequestId).catch(() => undefined);
    }

    harness.restore();
    vi.unstubAllEnvs();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function waitForInteractionRequestCount(
  interactionRequests: () => Array<{ id: string | number; params: unknown }>,
  count: number,
  harness: ReturnType<typeof createBridgeJsonRpcTestHarness>,
) {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    if (interactionRequests().length >= count) {
      return interactionRequests();
    }

    await harness.flushWork();
  }

  throw new Error(
    `Timed out waiting for ${count} interaction requests; got ${interactionRequests().length}`,
  );
}

it.sequential("coalesces 7 parallel identical URL auth prompts into one prompt and fans out the answer", async () => {
  await runScriptedElicitationTurns({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-parallel-1", status: "inProgress" },
          },
        },
        {
          kind: "requestBatch",
          requests: Array.from({ length: 7 }, (_, idx) =>
            gamesLikeUrlElicitation(idx + 1, "turn-parallel-1"),
          ),
        },
        {
          method: "turn/completed",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-parallel-1", status: "completed" },
          },
        },
      ],
    ],
    async run({
      harness,
      responseLogPath,
      interactionRequests,
      answerInteraction,
      startTurn,
    }) {
      const turnDone = startTurn("turn-1", "parallel auth batch");

      const requests = await waitForInteractionRequestCount(
        interactionRequests,
        1,
        harness,
      );

      await harness.flushWork();
      expect(interactionRequests()).toHaveLength(1);
      answerInteraction(requests[0]!.id, { action: "decline" });
      await turnDone;

      expect(interactionRequests()).toHaveLength(1);
      const outbound = readOutboundResponses(responseLogPath);
      expect(outbound).toHaveLength(7);

      for (const entry of outbound) {
        expect(entry).toEqual({
          jsonrpc: "2.0",
          id: expect.any(String),
          result: { action: "decline", content: null, _meta: null },
        });
      }
    },
  });
}, 30_000);

it.sequential("auto-declines retries after decline within the same turn and resets on the next turn", async () => {
  await runScriptedElicitationTurns({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-retry-1", status: "inProgress" },
          },
        },
        {
          kind: "requestBatch",
          requests: [1, 2, 3].map((idx) => gamesLikeUrlElicitation(idx)),
        },
        {
          kind: "requestBatch",
          requests: [4, 5, 6].map((idx) => gamesLikeUrlElicitation(idx)),
        },
        {
          method: "turn/completed",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-retry-1", status: "completed" },
          },
        },
      ],
      [
        {
          method: "turn/started",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-retry-2", status: "inProgress" },
          },
        },
        {
          kind: "request",
          ...gamesLikeUrlElicitation(7),
        },
        {
          method: "turn/completed",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-retry-2", status: "completed" },
          },
        },
      ],
    ],
    async run({
      harness,
      responseLogPath,
      interactionRequests,
      answerInteraction,
      startTurn,
    }) {
      const turn1Done = startTurn("turn-1", "wave 1 and wave 2");

      const wave1Requests = await waitForInteractionRequestCount(
        interactionRequests,
        1,
        harness,
      );

      await harness.flushWork();
      expect(interactionRequests()).toHaveLength(1);
      answerInteraction(wave1Requests[0]!.id, { action: "decline" });
      await turn1Done;

      expect(interactionRequests()).toHaveLength(1);

      const turn2Done = startTurn("turn-2", "next turn auth prompt");

      const turn2Requests = await waitForInteractionRequestCount(
        interactionRequests,
        2,
        harness,
      );

      answerInteraction(turn2Requests[1]!.id, { action: "accept" });
      await turn2Done;

      const outbound = readOutboundResponses(responseLogPath);
      expect(outbound).toHaveLength(7);

      for (const entry of outbound.slice(0, 6)) {
        expect(entry).toEqual({
          jsonrpc: "2.0",
          id: expect.any(String),
          result: { action: "decline", content: null, _meta: null },
        });
      }

      expect(outbound[6]).toEqual({
        jsonrpc: "2.0",
        id: "fx-req-7",
        result: { action: "accept", content: null, _meta: null },
      });
    },
  });
}, 30_000);

it.sequential("caps repeated post-accept URL re-elicitations within the same turn", async () => {
  await runScriptedElicitationTurns({
    turns: [
      [
        {
          method: "turn/started",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-cap-1", status: "inProgress" },
          },
        },
        { kind: "request", ...gamesLikeUrlElicitation(1, "turn-cap-1") },
        { kind: "request", ...gamesLikeUrlElicitation(2, "turn-cap-1") },
        { kind: "request", ...gamesLikeUrlElicitation(3, "turn-cap-1") },
        {
          method: "turn/completed",
          params: {
            threadId: "url-native-thread",
            turn: { id: "turn-cap-1", status: "completed" },
          },
        },
      ],
    ],
    async run({
      harness,
      responseLogPath,
      interactionRequests,
      answerInteraction,
      startTurn,
    }) {
      const turnDone = startTurn("turn-1", "repeat accept loop");

      const first = await waitForInteractionRequestCount(
        interactionRequests,
        1,
        harness,
      );

      answerInteraction(first[0]!.id, { action: "accept" });

      const second = await waitForInteractionRequestCount(
        interactionRequests,
        2,
        harness,
      );

      answerInteraction(second[1]!.id, { action: "accept" });

      await turnDone;

      expect(interactionRequests()).toHaveLength(2);
      const outbound = readOutboundResponses(responseLogPath);
      expect(
        outbound.map((entry) =>
          "result" in entry ? entry.result.action : null,
        ),
      ).toEqual(["accept", "accept", "decline"]);
    },
  });
}, 30_000);
