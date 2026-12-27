import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import {
  ASTRA,
  cleanupPools,
  createPool,
  ROUTE,
  success,
} from "./fixtures/codex-model-pool.js";
import { HandoffTiming, type HandoffSample } from "./handoff-timing.js";
import { parseCodexRequestBodyAsync } from "./request-body.js";

afterEach(cleanupPools);

const tag = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 24);

const output = {
  type: "function_call_output",
  call_id: "unique-call",
  output: "private output",
};

it("correlates a tool result through a real pool route without logging the body or identifiers", async () => {
  const samples: HandoffSample[] = [];

  const pool = await createPool(
    "event-stream",
    [
      {
        name: "paid",
        plan: "promax",
        unsupported: [],
        catalog: [ASTRA],
      },
    ],
    ({ account, model }) => success(account, model),
    undefined,
    (sample) => samples.push(sample),
  );

  const before = Date.now();

  const response = await pool.hub().handle(
    new Request(`https://hub.invalid${ROUTE}/v1/responses`, {
      method: "POST",
      headers: pool.turnHeaders(),
      body: JSON.stringify({ model: ASTRA, input: [output], stream: true }),
    }),
    "codex",
    "/v1/responses",
  );

  expect(response.status).toBe(200);
  await response.text();
  expect(samples).toHaveLength(1);
  expect(samples[0]).toMatchObject({
    thread: tag("synthetic-thread"),
    output: tag(output.call_id),
    attempt: 1,
    status: 200,
  });
  const sample = samples[0]!;
  expect(sample.ingressAtMs).toBeGreaterThanOrEqual(before);
  const stages = sample.stagesMs;
  expect(Object.keys(stages)).toEqual(
    expect.arrayContaining([
      "authorized",
      "readBody",
      "history",
      "parse",
      "wireReady",
      "accounts",
      "selectStart",
      "selected",
      "recordUse",
      "credentialsReady",
      "validated",
      "send",
      "response",
    ]),
  );
  const times = Object.values(stages);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(JSON.stringify(sample)).not.toMatch(
    /paid|private output|unique-call|synthetic-thread/,
  );
});

it("doesn't tag output by default or attribute old output to a later user request", async () => {
  const body = (input: unknown[]) =>
    new TextEncoder().encode(JSON.stringify({ input }));

  expect(
    (await parseCodexRequestBodyAsync(body([output]), new Headers()))
      .handoffOutput,
  ).toBeUndefined();
  expect(
    (
      await parseCodexRequestBodyAsync(
        body([output, { role: "user", content: "next" }]),
        new Headers(),
        true,
      )
    ).handoffOutput,
  ).toBeUndefined();
});

it("keeps repeated waits and clears earlier stage values on a retry", () => {
  const samples: HandoffSample[] = [];
  const timing = new HandoffTiming((sample) => samples.push(sample));
  timing.mark("waitStart");
  timing.mark("waitEnd");
  timing.mark("waitStart");
  timing.mark("waitEnd");
  timing.sent();
  timing.finish(503);
  timing.sent();
  timing.finish(200);
  expect(samples.map((sample) => sample.attempt)).toEqual([1, 2]);
  expect(Object.keys(samples[0]!.stagesMs)).toEqual([
    "waitStart",
    "waitEnd",
    "waitStart.2",
    "waitEnd.2",
    "send",
    "response",
  ]);
  expect(Object.keys(samples[1]!.stagesMs)).toEqual(["send", "response"]);
});
