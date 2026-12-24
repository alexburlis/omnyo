import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleLine } from "./bridge.js";
import {
  FULL_PERMISSION_OPTIONS,
  type FakePiBridgeHarness,
  startFakePiBridge,
} from "./test-support.js";

let harness: FakePiBridgeHarness;

let dumpPath: string;

beforeEach(async () => {
  harness = await startFakePiBridge({
    prefix: "omnyo-pi-tool-schema-",
    initialize: true,
  });
  dumpPath = join(harness.workspaceDir, "tools.ndjson");
  vi.stubEnv("FAKE_PI_TOOLS_DUMP", dumpPath);
}, 30_000);

afterEach(async () => {
  await harness.teardown();
}, 30_000);

it("carries descriptions, unions, constants, integers, and closed objects into the registered tool", async () => {
  await harness.request(1, "thread/start", {
    threadId: "thr_schema",
    cwd: harness.workspaceDir,
    instructionMode: "append",
    options: FULL_PERMISSION_OPTIONS,
    dynamicTools: [
      {
        name: "omnyo_rich",
        description: "A richly typed Omnyo tool.",
        inputSchema: {
          type: "object",
          description: "The call.",
          additionalProperties: false,
          required: ["mode", "count"],
          properties: {
            mode: {
              type: "string",
              enum: ["fast", "slow"],
              description: "How fast.",
            },
            count: { type: "integer", description: "How many.", minimum: 1 },
            label: {
              type: ["string", "null"],
              description: "An optional label.",
            },
            target: {
              description: "A path or an id.",
              anyOf: [
                {
                  type: "object",
                  properties: { path: { type: "string" } },
                  required: ["path"],
                },
                {
                  type: "object",
                  properties: { id: { type: "string" } },
                  required: ["id"],
                },
              ],
            },
            kind: { const: "file", description: "Always file." },
          },
        },
      },
    ],
  });
  expect(existsSync(dumpPath)).toBe(true);

  const registered = readFileSync(dumpPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          name: string;
          description: string;
          parameters: Record<string, unknown>;
        },
    );

  const tool = registered.find((entry) => entry.name === "omnyo_rich");
  expect(tool).toBeDefined();
  expect(tool!.description).toBe("A richly typed Omnyo tool.");

  const parameters = tool!.parameters as {
    description?: string;
    additionalProperties?: boolean;
    required?: string[];
    properties: Record<string, Record<string, unknown>>;
  };

  expect(parameters.description).toBe("The call.");
  expect(parameters.additionalProperties).toBe(false);
  expect(parameters.required).toEqual(["mode", "count"]);
  expect(parameters.properties.mode).toMatchObject({
    description: "How fast.",
    anyOf: [{ const: "fast" }, { const: "slow" }],
  });
  expect(parameters.properties.count).toMatchObject({
    type: "integer",
    description: "How many.",
  });
  expect(parameters.properties.label).toMatchObject({
    description: "An optional label.",
    anyOf: [{ type: "string" }, { type: "null" }],
  });
  expect(parameters.properties.target).toMatchObject({
    description: "A path or an id.",
    anyOf: [
      {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
      {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    ],
  });
  expect(parameters.properties.kind).toMatchObject({
    const: "file",
    description: "Always file.",
  });
}, 30_000);

it("activates only eager tools and omnyo_lookup initially, appends unique lookup matches, forwards catalogRevision, and resets on the next turn", async () => {
  const activeDumpPath = join(harness.workspaceDir, "active-tools.ndjson");
  vi.stubEnv("FAKE_PI_ACTIVE_TOOLS_DUMP", activeDumpPath);

  const readSnapshots = () =>
    existsSync(activeDumpPath)
      ? readFileSync(activeDumpPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];

  const startRes = await harness.request(10, "thread/start", {
    threadId: "thr_lazy",
    cwd: harness.workspaceDir,
    instructionMode: "append",
    catalogRevision: "cat_pi_revision_0000000001",
    options: FULL_PERMISSION_OPTIONS,
    dynamicTools: [
      {
        name: "omnyo_lookup",
        description: "Lookup procedures.",
        inputSchema: { type: "object", properties: {} },
        exposure: "eager",
      },
      {
        name: "deferred_pi_tool",
        description: "Deferred Pi tool.",
        inputSchema: { type: "object", properties: {} },
        exposure: "deferred-lookup",
      },
    ],
  });

  const providerThreadId = (startRes.result as { providerThreadId: string })
    .providerThreadId;

  expect(readSnapshots().at(-1)).toEqual([
    "read",
    "bash",
    "edit",
    "write",
    "omnyo_lookup",
  ]);

  const turn1 = await harness.request(11, "turn/start", {
    threadId: "thr_lazy",
    providerThreadId,
    clientRequestId: "creq_p23456789a",
    input: [
      {
        type: "text",
        text: '/tool omnyo_lookup {"query":"ambiguous"}',
        mentions: [],
      },
    ],
    options: FULL_PERMISSION_OPTIONS,
  });

  expect(turn1.error).toBeUndefined();

  const ambigCall = await harness.waitForMessage(
    (m) => m.method === "item/tool/call",
    "ambiguous lookup call",
  );

  expect(
    (ambigCall.params as { catalogRevision?: string }).catalogRevision,
  ).toBe("cat_pi_revision_0000000001");

  handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: ambigCall.id,
      result: {
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              status: "ambiguous",
              matches: [{ id: "tool:deferred_pi_tool" }],
            }),
          },
        ],
      },
    }),
  );

  const boundary1 = await harness.waitForTurnBoundary("thr_lazy");
  expect(readSnapshots()).toHaveLength(1);

  const turn2 = await harness.request(12, "turn/start", {
    threadId: "thr_lazy",
    providerThreadId,
    clientRequestId: "creq_p23456789b",
    input: [
      {
        type: "text",
        text: '/tool omnyo_lookup {"id":"tool:deferred_pi_tool"}',
        mentions: [],
      },
    ],
    options: FULL_PERMISSION_OPTIONS,
  });

  expect(turn2.error).toBeUndefined();

  const exactCall = await harness.waitForMessage(
    (m) => m.method === "item/tool/call" && m.id !== ambigCall.id,
    "exact lookup call",
  );

  handleLine(
    JSON.stringify({
      jsonrpc: "2.0",
      id: exactCall.id,
      result: {
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              status: "matched",
              kind: "tool",
              toolName: "deferred_pi_tool",
              content: "Use deferred_pi_tool.",
            }),
          },
        ],
      },
    }),
  );

  await harness.waitForTurnBoundary("thr_lazy", boundary1);
  expect(readSnapshots().at(-1)).toEqual([
    "read",
    "bash",
    "edit",
    "write",
    "omnyo_lookup",
    "deferred_pi_tool",
  ]);

  const countAfterActivate = readSnapshots().length;

  const turn3 = await harness.request(13, "turn/start", {
    threadId: "thr_lazy",
    providerThreadId,
    clientRequestId: "creq_p23456789c",
    input: [{ type: "text", text: "new turn", mentions: [] }],
    options: FULL_PERMISSION_OPTIONS,
  });

  expect(turn3.error).toBeUndefined();

  await harness.waitFor(
    () => readSnapshots().length > countAfterActivate,
    "reset",
  );
  expect(readSnapshots().at(-1)).toEqual([
    "read",
    "bash",
    "edit",
    "write",
    "omnyo_lookup",
  ]);
}, 30_000);
