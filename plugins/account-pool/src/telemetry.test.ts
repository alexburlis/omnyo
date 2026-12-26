import { zstdCompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { describe, it, expect, vi } from "vitest";
import { parseCodexRequestBody } from "./request-body.js";
import {
  PoolTelemetry,
  TELEMETRY_MIGRATION,
  TRAFFIC_MIGRATION,
} from "./telemetry.js";
import { quotaSchema, EMPTY_FAMILY_WEEKLY } from "./contracts.js";

function setup() {
  const db = new Database(":memory:");
  db.exec(TELEMETRY_MIGRATION);
  db.exec(TRAFFIC_MIGRATION);
  let now = 1000;

  return {
    db,
    telemetry: new PoolTelemetry(db, () => now),
    time: (v: number) => {
      now = v;
    },
  };
}

const request = new TextEncoder().encode(
  JSON.stringify({
    model: "gpt-6.1-sol",
    service_tier: "fast",
    reasoning: { effort: "medium" },
    input: "private prompt",
  }),
);

const terminal = JSON.stringify({
  type: "response.completed",
  response: {
    service_tier: "default",
    output: [{ text: "private output" }],
    usage: {
      input_tokens: 30,
      output_tokens: 20,
      input_tokens_details: { cached_tokens: 10 },
      output_tokens_details: { reasoning_tokens: 5 },
    },
  },
});

describe("pool telemetry", () => {
  it("counts coincident changes only for comparable same-session drops without retaining inputs or digests", async () => {
    const { db, telemetry } = setup();

    async function measure(
      session: string,
      account: string,
      cached: number | null,
      change: string,
    ) {
      const headers = new Headers({ "thread-id": session });

      const body = new TextEncoder().encode(
        JSON.stringify({
          model: "model",
          instructions: "private-rule-" + change,
          tools: [{ name: "private-tool-" + change }],
        }),
      );

      const parsed = parseCodexRequestBody(body, headers);

      const observer = telemetry.start(
        account,
        body,
        headers,
        parsed.measurement,
        parsed.cacheContext,
      )!;

      const event = {
        type: "response.completed",
        response: {
          usage: {
            input_tokens: 10000,
            output_tokens: 100,
            input_tokens_details: { cached_tokens: cached },
          },
        },
      };

      const data = "data: " + JSON.stringify(event) + "\n\n";
      expect(
        await observer
          .wrap(
            new Response(data, {
              headers: { "content-type": "text/event-stream" },
            }),
          )
          .text(),
      ).toBe(data);
      expect(
        JSON.stringify(db.prepare("SELECT * FROM pool_measurements").all()),
      ).not.toContain(parsed.cacheContext!.session);
    }

    await measure("private-session", "a", 9500, "one");
    await measure("private-other", "b", 100, "two");
    await measure("private-session", "b", 100, "two");
    await measure("private-session", "b", 9500, "two");
    await measure("private-session", "b", null, "two");
    await measure("private-session", "b", 100, "two");
    expect(telemetry.report(null).promptCache).toEqual({
      comparisons: 2,
      drops: 1,
      account: 1,
      instructions: 1,
      tools: 1,
      model: 0,
    });
    expect(telemetry.report("b").promptCache).toBeUndefined();
    expect(
      JSON.stringify(db.prepare("SELECT * FROM pool_measurements").all()),
    ).not.toContain("private-");
    db.close();
  });

  it.each(["identity", "zstd"])(
    "uses only validated routing metadata for %s without parsing the request again",
    (encoding) => {
      const { db, telemetry } = setup();
      const headers = new Headers({ "content-encoding": encoding });

      const metadata = {
        model: "gpt-6.1-sol",
        service_tier: "fast",
        reasoning: { effort: "medium" },
      };

      const json = Buffer.from(
        JSON.stringify({
          ...metadata,
          input: "private prompt",
          reasoning: { ...metadata.reasoning, summary: "private summary" },
        }),
      );

      const body = encoding === "zstd" ? zstdCompressSync(json) : json;
      const parsed = parseCodexRequestBody(body, headers);
      expect(parsed.measurement).toEqual(metadata);
      const parse = vi.spyOn(JSON, "parse");

      try {
        telemetry.start("account", body, headers, parsed.measurement)!.failed();
        expect(parse).not.toHaveBeenCalled();
      } finally {
        parse.mockRestore();
      }

      expect(
        db.prepare("SELECT metadata FROM pool_measurements").all(),
      ).toEqual([{ metadata: JSON.stringify(metadata) }]);
      db.close();
    },
  );

  it("preserves telemetry validation and the original encoding rules", () => {
    const { db, telemetry } = setup();

    const invalid = Buffer.from(
      JSON.stringify({
        model: "fixture",
        reasoning: { effort: "x".repeat(81) },
      }),
    );

    const headers = new Headers();
    const parsed = parseCodexRequestBody(invalid, headers);
    expect(parsed.model).toBe("fixture");
    expect(parsed.measurement).toBeNull();
    expect(
      telemetry.start("account", invalid, headers, parsed.measurement),
    ).toBeNull();
    const compressed = zstdCompressSync(request);
    const mixed = new Headers({ "content-encoding": "ZSTD" });
    const routed = parseCodexRequestBody(compressed, mixed);
    expect(routed.model).toBe("gpt-6.1-sol");
    expect(
      telemetry.start("account", compressed, mixed, routed.measurement),
    ).toBeNull();
    expect(db.prepare("SELECT * FROM pool_measurements").all()).toEqual([]);
    db.close();
  });

  it("measures completed responses with an unknown serving tier", async () => {
    const { db, telemetry, time } = setup();
    const event = JSON.parse(terminal);
    event.response.service_tier = null;
    const observer = telemetry.start("account", request, new Headers())!;
    time(2000);
    await observer
      .wrap(
        new Response(`data: ${JSON.stringify(event)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .text();
    expect(telemetry.report(null).rows[0]).toMatchObject({
      servedTier: null,
      completed: 1,
      outputTokens: 20,
      medianTps: 20,
    });
    db.close();
  });
  it("passes fragmented SSE bytes unchanged and persists only measurements", async () => {
    const { db, telemetry, time } = setup();
    const text = `event: response.completed\r\ndata: ${terminal}\r\n\r\n`;
    let i = 0;

    const upstream = new Response(
      new ReadableStream({
        pull(c) {
          time(1200 + i);

          if (i >= text.length) {
            c.close();

            return;
          }

          c.enqueue(new TextEncoder().encode(text.slice(i, i + 7)));
          i += 7;
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

    const observer = telemetry.start("account", request, new Headers())!;
    expect(await observer.wrap(upstream).text()).toBe(text);
    const report = telemetry.report(null);
    expect(report.rows[0]).toMatchObject({
      requestedTier: "fast",
      servedTier: "default",
      completed: 1,
      inputTokens: 30,
      cachedInputTokens: 10,
      outputTokens: 20,
      reasoningTokens: 5,
    });

    const stored = JSON.stringify(
      db.prepare("SELECT * FROM pool_measurements").all(),
    );

    expect(stored).not.toContain("private prompt");
    expect(stored).not.toContain("private output");
    db.close();
  });
  it("skips ordinary deltas and accepts nullable token details on completion", async () => {
    const { db, telemetry } = setup();
    const observer = telemetry.start("account", request, new Headers())!;
    const event = JSON.parse(terminal);
    event.response.usage.input_tokens_details = null;
    event.response.usage.output_tokens_details = null;

    const delta =
      'data: {"type":"response.output_text.delta","delta":"sample"}\n\n';

    const text =
      delta.repeat(100) + "data: " + JSON.stringify(event) + "\n\n" + delta;

    const parse = vi.spyOn(JSON, "parse");

    try {
      expect(
        await observer
          .wrap(
            new Response(text, {
              headers: { "content-type": "text/event-stream" },
            }),
          )
          .text(),
      ).toBe(text);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }

    expect(telemetry.report(null).rows[0]).toMatchObject({
      completed: 1,
      outputTokens: 20,
    });
    db.close();
  });
  it("does not mistake terminal-looking deltas for a result and accepts escaped types", async () => {
    const { db, telemetry } = setup();

    const text =
      'data: {"type":"response.output_text.delta","delta":"response.done"}\r\n\r\n' +
      "data: " +
      terminal.replace("completed", "comple\\u0074ed") +
      "\r\n\r\n";

    const response = telemetry.start("account", request, new Headers())!.wrap(
      new Response(text, {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    expect(await response.text()).toBe(text);
    expect(telemetry.report(null).rows[0]).toMatchObject({
      completed: 1,
      outputTokens: 20,
    });
    db.close();
  });
  it("reports missing terminal usage and canceled streams without success", async () => {
    const { db, telemetry } = setup();
    await telemetry
      .start("account", request, new Headers())!
      .wrap(
        new Response("data: {}\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .text();

    const response = telemetry.start("account", request, new Headers())!.wrap(
      new Response(new ReadableStream({ cancel() {} }), {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    await response.body!.cancel();
    expect(telemetry.report(null).rows[0]).toMatchObject({
      requests: 2,
      completed: 0,
      unmeasured: 2,
      medianTps: null,
    });
    db.close();
  });
  it("deduplicates carried quota and separates reset windows", () => {
    const { db, telemetry, time } = setup();

    const quota = (at: number, used: number, reset: number) =>
      quotaSchema.parse({
        accountId: "00000000-0000-4000-8000-000000000001",
        usageRestriction: null,
        extraUsage: null,
        fiveHourUtilization: null,
        fiveHourResetAt: null,
        fiveHourStatus: null,
        sevenDayUtilization: null,
        sevenDayResetAt: null,
        sevenDayStatus: null,
        representativeClaim: null,
        familyWeekly: EMPTY_FAMILY_WEEKLY,
        observedAt: null,
        heldUntil: null,
        error: null,
        limitWindows: [
          {
            slot: "primary",
            windowMinutes: 60,
            utilization: used,
            resetAt: reset,
            observedAt: at,
            source: "header",
            status: "allowed",
          },
        ],
      });

    telemetry.observeQuota(quota(1000, 0.1, 100000));
    telemetry.observeQuota(quota(1000, 0.1, 100000));
    time(2000);
    telemetry.observeQuota(quota(2000, 0.12, 101000));
    time(3000);
    telemetry.observeQuota(quota(3000, 0.01, 200000));
    const report = telemetry.report(null);
    expect(report.windows).toHaveLength(2);
    expect(report.windows[0]).toMatchObject({
      attribution: "unattributed",
      deltaPercent: 2,
    });
    expect(report.windows[1]).toMatchObject({
      attribution: "reset",
      deltaPercent: null,
    });
    db.close();
  });
  it("marks oversized events and JSON responses unmeasured without changing bytes", async () => {
    const { db, telemetry } = setup();

    for (const [body, type] of [
      [
        "data: " + "x".repeat(2 * 1024 * 1024 + 1) + "\n\n",
        "text/event-stream",
      ],
      [JSON.stringify({ usage: { output_tokens: 10 } }), "application/json"],
    ]) {
      const response = telemetry
        .start("account", request, new Headers())!
        .wrap(new Response(body, { headers: { "content-type": type! } }));

      expect(await response.text()).toBe(body);
    }

    expect(telemetry.report(null).rows[0]).toMatchObject({
      requests: 2,
      completed: 0,
      unmeasured: 2,
    });
    db.close();
  });
  it("keeps overlapping and mixed-tier quota intervals unattributed", async () => {
    const { db, telemetry, time } = setup();

    const quota = (at: number, used: number) =>
      quotaSchema.parse({
        accountId: "00000000-0000-4000-8000-000000000001",
        usageRestriction: null,
        extraUsage: null,
        fiveHourUtilization: null,
        fiveHourResetAt: null,
        fiveHourStatus: null,
        sevenDayUtilization: null,
        sevenDayResetAt: null,
        sevenDayStatus: null,
        representativeClaim: null,
        familyWeekly: EMPTY_FAMILY_WEEKLY,
        observedAt: null,
        heldUntil: null,
        error: null,
        limitWindows: [
          {
            slot: "primary",
            windowMinutes: 60,
            utilization: used,
            resetAt: 100000,
            observedAt: at,
            source: "header",
            status: "allowed",
          },
        ],
      });

    const account = "00000000-0000-4000-8000-000000000001";
    telemetry.observeQuota(quota(1000, 0.1));
    time(1100);
    const a = telemetry.start(account, request, new Headers())!;
    time(1200);
    telemetry.observeQuota(quota(1200, 0.11));
    expect(telemetry.report(null).windows[0]?.attribution).toBe("unattributed");
    time(1300);
    await a
      .wrap(
        new Response("data: " + terminal + "\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .text();
    time(1400);

    const b = telemetry.start(
      account,
      new TextEncoder().encode(
        JSON.stringify({ model: "gpt-6.1-sol", service_tier: "ultrafast" }),
      ),
      new Headers(),
    )!;

    time(1500);
    await b
      .wrap(
        new Response("data: " + terminal + "\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
      )
      .text();
    time(1600);
    telemetry.observeQuota(quota(1600, 0.15));
    expect(telemetry.report(null).windows.at(-1)?.attribution).toBe(
      "unattributed",
    );
    db.close();
  });
  it("does not break transport when storage fails", async () => {
    const { db, telemetry } = setup();
    db.close();

    const response = telemetry.start("account", request, new Headers())!.wrap(
      new Response("data: " + terminal + "\n\n", {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    expect(await response.text()).toContain(terminal);
  });
});

it("measures uploaded patch bytes by owner chat without retaining request metadata", () => {
  const { db, telemetry, time } = setup();
  const context = { viaRelay: true, lookup: vi.fn(() => "thr_two") };

  const identity = {
    hostId: "host_a",
    actorUserId: "local-owner",
    sessionId: "thr_one",
  };

  const headers = new Headers({ "thread-id": "provider-session" });
  telemetry.recordUpload(context, identity, headers, 1000, false);
  telemetry.recordUpload(context, identity, headers, 12, true);
  expect(context.lookup).not.toHaveBeenCalled();
  telemetry.recordUpload(
    { ...context, viaRelay: false },
    { ...identity, sessionId: null },
    headers,
    400,
    false,
  );
  telemetry.recordUpload(
    context,
    { ...identity, actorUserId: "other" },
    headers,
    700,
    false,
  );
  expect(telemetry.uploads().rows).toEqual([
    {
      threadId: "thr_one",
      route: "relay",
      requests: 2,
      uploadBytes: 1012,
      historyRequests: 1,
    },
    {
      threadId: "thr_two",
      route: "other",
      requests: 1,
      uploadBytes: 400,
      historyRequests: 0,
    },
  ]);
  time(Date.UTC(2026, 1, 1));
  expect(telemetry.uploads().rows).toEqual([]);
  telemetry.recordUpload(
    context,
    { ...identity, sessionId: null },
    new Headers(),
    123,
    false,
  );
  expect(db.prepare("SELECT thread FROM pool_uploads").all()).toEqual([
    { thread: "unattributed" },
  ]);
  db.close();
});
