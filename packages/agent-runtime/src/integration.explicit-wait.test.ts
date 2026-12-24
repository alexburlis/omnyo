import { randomInt } from "node:crypto";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  explicitWaitContextSchema,
  requireThreadEventScopeTurnId,
  toolCallResponseSchema,
  yieldInputSchema,
  yieldOriginSchema,
  type ClientTurnRequestId,
  type DynamicTool,
  type PromptInput,
  type ThreadEvent,
} from "@omnyo/domain";
import type { AgentRuntimeExecutionOptions } from "./types.js";
import {
  cleanup,
  createTestRuntime,
  getAgentText,
  waitForThreadTurnCompletedCount,
} from "./test/runtime-integration-harness.js";

interface Harness {
  app: { request(path: string, init: RequestInit): Promise<Response> };
  deps: unknown;
  db: unknown;
}

interface World {
  sessionId: string;
  projectId: string;
  environmentId: string;
}

interface Submit {
  command: {
    type: string;
    threadId: string;
    requestId: ClientTurnRequestId;
    input: PromptInput[];
    target: { mode: string };
    resumeContext: { providerId: string; providerThreadId: string };
  };
}

type Job = { id: string };

type Turn = { threadId: string; turnId: string };

function fixture<T>(relativePath: string): Promise<T> {
  const url = new URL(relativePath, new URL("../../../", import.meta.url)).href;

  return import(/* @vite-ignore */ url);
}

const [app, inbox, waits, commands, seed, sessions, store, boundary] =
  await Promise.all([
    fixture<{
      withTestHarness(cb: (harness: Harness) => Promise<void>): Promise<void>;
    }>("apps/server/test/helpers/test-app.ts"),
    fixture<{
      seedInboxWorld(harness: Harness, host: string): World;
      seedChat(world: World): { id: string };
      ownerSend(
        world: World,
        threadId: string,
        text: string,
        model?: string,
      ): Promise<unknown>;
      startSubmittedTurn(world: World, threadId: string): Promise<Turn>;
      pendingSubmitCount(world: World, threadId: string): number;
    }>("apps/server/test/inbox/inbox-driver.ts"),
    fixture<{
      enableWaits(world: World): void;
      seedJob(world: World, threadId: string): Job;
      finishJob(world: World, job: Job, exitCode: number): Promise<void>;
      yieldFor(
        world: World,
        turn: Turn,
        handles: { kind: "terminal"; id: string }[],
      ): Promise<unknown>;
    }>("apps/server/test/inbox/explicit-driver.ts"),
    fixture<{
      internalAuthHeaders(harness: Harness): HeadersInit;
      waitForQueuedCommand(
        harness: Harness,
        match: (row: Submit) => boolean,
        timeoutMs: number,
      ): Promise<Submit>;
      reportQueuedCommandSuccess(
        harness: Harness,
        row: Submit,
        result: { trace: { spans: [] } },
      ): Promise<Response>;
    }>("apps/server/test/helpers/commands.ts"),
    fixture<{
      seedThread(
        deps: unknown,
        args: { projectId: string; environmentId: string },
      ): { id: string };
    }>("apps/server/test/helpers/seed.ts"),
    fixture<{
      heartbeatSession(
        db: unknown,
        sessionId: string,
        expiresAt: number,
      ): { instanceId: string } | null;
    }>("packages/db/src/data/sessions.ts"),
    fixture<{
      getWait(db: unknown, id: string): { yieldEvidence: string | null } | null;
      getOpenTurnMark(db: unknown, threadId: string): unknown;
    }>("apps/server/src/services/inbox/store.ts"),
    fixture<{ YIELD_TOOL: DynamicTool }>(
      "apps/server/src/services/inbox/yield-boundary.ts",
    ),
  ]);

function disabledControl() {
  return app.withTestHarness(async (harness) => {
    const world = inbox.seedInboxWorld(harness, "host-disabled");
    const { id } = inbox.seedChat(world);
    const job = waits.seedJob(world, id);
    await inbox.ownerSend(world, id, "Exercise the disabled handler.");
    const turn = await inbox.startSubmittedTurn(world, id);
    expect(
      await waits.yieldFor(world, turn, [{ kind: "terminal", id: job.id }]),
    ).toEqual({
      kind: "rejected",
      reason: "This runtime does not support confirmed suspension.",
    });
    expect(inbox.pendingSubmitCount(world, id)).toBe(0);
  });
}

const isolatedPool =
  process.env.OMNYO_EXPLICIT_WAIT_CODEX === "isolated-included-no-overage";

const optedIn =
  isolatedPool ||
  process.env.OMNYO_EXPLICIT_WAIT_CODEX === "direct-included-no-overage";

function poolRoute() {
  const port = z.coerce
    .number()
    .int()
    .min(1024)
    .max(65535)
    .parse(process.env.OMNYO_TEST_POOL_PORT);

  const token = process.env.OMNYO_TEST_POOL_CAPABILITY;

  if (!token || !/^[a-f0-9]{64}$/.test(token))
    throw new Error("Missing isolated pool capability");

  return { url: "http://127.0.0.1:" + port, token };
}

function isolatedEnvironment(dir: string) {
  const { url, token } = poolRoute();

  return Object.entries({
    CODEX_OPENAI_BASE_URL: url + "/v1",
    CODEX_POOL_AUTH_TOKEN: token,
    CODEX_HOME: dir,
  }).map(([name, value]) => ({
    name,
    value,
    source: { plugin: "account-pool" },
    reason: "Isolated subscription fixture",
  }));
}

function verifiedOptions(): AgentRuntimeExecutionOptions {
  const model = process.env.OMNYO_EXPLICIT_WAIT_INCLUDED_CODEX_MODEL?.trim();

  if (
    !optedIn ||
    !model ||
    [
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "OPENAI_BASE_URL",
      "CODEX_OPENAI_BASE_URL",
      "CODEX_POOL_AUTH_TOKEN",
      "CODEX_HOME",
      "OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND",
      "OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS",
    ].some((key) => process.env[key])
  ) {
    throw new Error(
      "Requires a verified included model and no inherited Codex route overrides",
    );
  }

  return {
    model,
    serviceTier: "default",
    reasoningLevel: "low",
    permissionMode: "auto",
    permissionScope: "workspace",
    approvalReviewer: "automatic",
    permissionEscalation: "deny",
    providerOptions: { memoryEnabled: false, providerSubagentsEnabled: false },
  };
}

async function includedAccount(ctx: ReturnType<typeof createTestRuntime>) {
  if (isolatedPool) {
    const { url, token } = poolRoute();

    const response = await fetch(url + "/allowance", {
      headers: { "x-omnyo-account-pool-token": token },
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) throw new Error("Cannot verify pinned subscription");

    const verified = z
      .object({
        identity: z.string().min(1),
        includedOnly: z.literal(true),
        model: z.literal(
          process.env.OMNYO_EXPLICIT_WAIT_INCLUDED_CODEX_MODEL ?? "",
        ),
      })
      .parse(await response.json());

    return verified.identity;
  }

  const result = await ctx.runtime.providerUsage({ providerId: "codex" });

  if (
    !result.supported ||
    result.profileScoped ||
    result.usage.status !== "ok" ||
    !result.usage.planLabel ||
    typeof result.usage.accountKey !== "string" ||
    !result.usage.accountKey.startsWith("openai:chatgpt:") ||
    result.usage.windows.length === 0 ||
    result.usage.windows.some(
      (window) =>
        window.cost ||
        window.usedPercent >= 100 ||
        !(Date.parse(window.resetsAt ?? "") > Date.now()),
    )
  ) {
    throw new Error(
      "Cannot verify available direct ChatGPT subscription quota",
    );
  }

  return result.usage.accountKey;
}

const responseSchema = z.object({
  kind: z.literal("yielding"),
  waitId: z.string().min(1),
  generation: z.number().int().positive(),
});

const eventReceiptSchema = z.object({
  acceptedEvents: z.array(
    z.object({ threadId: z.string(), sequence: z.number().int() }),
  ),
  rejectedEvents: z.array(z.unknown()).max(0),
  duplicateEvents: z.literal(0).optional(),
});

async function runRealFixture(harness: Harness) {
  const options = verifiedOptions();
  const world = inbox.seedInboxWorld(harness, "host-included");
  const { projectId, environmentId, sessionId } = world;

  const session = sessions.heartbeatSession(
    harness.db,
    sessionId,
    Date.now() + 210_000,
  );

  if (!session) throw new Error("Missing isolated daemon session");
  waits.enableWaits(world);

  const { id: threadId } = seed.seedThread(harness.deps, {
    projectId,
    environmentId,
  });

  const job = waits.seedJob(world, threadId);
  const handle = { kind: "terminal", id: job.id } as const;

  async function post(
    path: string,
    payload: object,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await harness.app.request("/internal/session/" + path, {
      method: "POST",
      headers: commands.internalAuthHeaders(harness),
      body: JSON.stringify({ sessionId, ...payload }),
      signal,
    });

    expect(response.status).toBe(200);

    return response.json();
  }

  const receipts: { event: ThreadEvent; sequence: number }[] = [];
  const marks: unknown[] = [];
  let index = 0;
  let delivery = Promise.resolve();
  let deliveryError: unknown;

  async function drain() {
    await delivery;

    if (deliveryError) throw deliveryError;
  }

  const responses: z.infer<typeof responseSchema>[] = [];

  const ctx = createTestRuntime("codex", {
    onEvent(event) {
      const firstEventIndex = ++index;
      delivery = delivery
        .then(async () => {
          if (deliveryError) return;
          expect(event.threadId).toBe(threadId);

          const receipt = eventReceiptSchema.parse(
            await post("events", {
              firstEventIndex,
              eventGroups: [{ threadId, events: [event] }],
            }),
          );

          if (
            event.type === "turn/started" ||
            event.type === "turn/input/accepted" ||
            event.type === "turn/completed"
          ) {
            expect(receipt.acceptedEvents).toHaveLength(1);
          }

          for (const accepted of receipt.acceptedEvents) {
            expect(accepted.threadId).toBe(threadId);
            expect(accepted.sequence).toBeGreaterThan(
              receipts.at(-1)?.sequence ?? 0,
            );
            receipts.push({ event, sequence: accepted.sequence });
          }

          if (event.type === "turn/input/accepted") {
            marks.push(store.getOpenTurnMark(harness.db, threadId));
          }
        })
        .catch((error: unknown) => {
          deliveryError = error;
        });
    },
    async onToolCall(request, signal) {
      const eventsThrough = index;
      await drain();

      if (
        request.threadId !== threadId ||
        request.tool !== boundary.YIELD_TOOL.name
      ) {
        throw new Error("Unexpected tool call in the isolated wait fixture");
      }

      const response = toolCallResponseSchema.parse(
        await post(
          "tool-call",
          {
            threadId,
            providerThreadId: request.providerThreadId,
            turnId: request.turnId,
            callId: request.callId,
            tool: request.tool,
            arguments: request.arguments,
            yieldOrigin: request.yieldOrigin,
            daemonInstanceId: session.instanceId,
            eventsThrough,
          },
          signal,
        ),
      );

      const content = response.contentItems[0];

      if (response.success && content?.type === "inputText") {
        responses.push(responseSchema.parse(JSON.parse(content.text)));
      }

      return response;
    },
  });

  async function nextSubmit() {
    const row = await commands.waitForQueuedCommand(
      harness,
      ({ command }) =>
        command.type === "turn.submit" && command.threadId === threadId,
      5_000,
    );

    expect(inbox.pendingSubmitCount(world, threadId)).toBe(1);

    return row;
  }

  async function run(row: Submit, count: number) {
    const { requestId, input } = row.command;
    const start = ctx.events.length;

    const result = await ctx.runtime.runTurn({
      threadId,
      clientRequestId: requestId,
      input,
      options,
    });

    expect(result.status).toBe("started");
    await commands.reportQueuedCommandSuccess(harness, row, {
      trace: { spans: [] },
    });
    await waitForThreadTurnCompletedCount({
      ctx,
      threadId,
      count,
      label: "Codex completed turn",
      timeoutMs: 65_000,
    });
    await drain();

    const events = ctx.events.slice(start);
    const completed = events.filter((event) => event.type === "turn/completed");
    expect(completed).toHaveLength(1);
    const turnId = requireThreadEventScopeTurnId(completed[0]);
    const { providerId, providerThreadId } = row.command.resumeContext;
    expect(providerId).toBe("codex");
    expect(completed[0].providerThreadId).toBe(providerThreadId);
    expect(completed[0].status).toBe("completed");
    const scope = { kind: "turn", turnId };
    const starts = events.filter((event) => event.type === "turn/started");
    expect(starts).toMatchObject([{ scope, providerThreadId }]);
    expect(starts[0].parentToolCallId).toBeUndefined();
    expect(
      events.filter((event) => event.type === "turn/input/accepted"),
    ).toMatchObject([{ clientRequestId: requestId, scope, providerThreadId }]);
    expect(inbox.pendingSubmitCount(world, threadId)).toBe(0);

    return { turnId, completed: completed[0], events };
  }

  try {
    const account = await includedAccount(ctx);

    const { providerThreadId } = await ctx.runtime.startThread({
      environmentId,
      projectId,
      threadId,
      providerId: "codex",
      options,
      ...(isolatedPool
        ? { contributedEnv: isolatedEnvironment(ctx.tmpDir) }
        : {}),
      dynamicTools: [boundary.YIELD_TOOL],
    });

    await drain();
    expect(
      receipts.some(
        ({ event }) =>
          event.type === "thread/identity" &&
          event.providerThreadId === providerThreadId,
      ),
    ).toBe(true);

    const args = yieldInputSchema.parse({
      handles: [handle],
      mode: "all",
      deadline: Date.now() + 180_000,
      requestKey: "test-wait",
      nextStep:
        "Report only the terminal exit code as a decimal integer. No tools.",
    });

    await inbox.ownerSend(
      world,
      threadId,
      [
        "Call yieldUntil exactly once with the following JSON. Do no other work.",
        "When it returns yielding, end the turn immediately. Do not retry or use other tools.",
        "Only on the next turn, read the wait result and follow nextStep.",
        JSON.stringify(args),
      ].join("\n"),
      options.model,
    );
    const rootRequest = await nextSubmit();
    const root = await run(rootRequest, 1);
    expect(ctx.toolCalls).toHaveLength(1);
    const call = ctx.toolCalls[0];
    const origin = yieldOriginSchema.parse(call.yieldOrigin);
    expect(call).toMatchObject({
      threadId,
      providerThreadId,
      tool: boundary.YIELD_TOOL.name,
      turnId: root.turnId,
    });
    expect(call.arguments).toEqual(args);
    expect(origin.providerThreadId).toBe(providerThreadId);
    expect(root.completed).toMatchObject({
      providerThreadId,
      yieldOrigin: origin,
      providerCheckpointId: origin.providerTurnId,
    });
    expect(responses).toHaveLength(1);
    const { waitId, generation } = responses[0];
    const wait = store.getWait(harness.db, waitId);
    expect(wait).toMatchObject({
      threadId,
      generation,
      explicitPhase: "waiting",
      ownerTurnId: root.turnId,
      yieldCallId: call.callId,
    });

    const started = receipts.find(
      ({ event }) =>
        event.type === "item/started" && event.item.id === call.callId,
    );

    if (!started || !wait?.yieldEvidence)
      throw new Error("Missing stored call evidence");
    expect(JSON.parse(wait.yieldEvidence)).toMatchObject({
      origin,
      sessionId,
      instanceId: session.instanceId,
      sequence: started.sequence,
    });

    if ((await includedAccount(ctx)) !== account)
      throw new Error("Subscription changed");
    const exitCode = randomInt(10, 126);
    await waits.finishJob(world, job, exitCode);
    const resumedRequest = await nextSubmit();
    const { input, target, requestId } = resumedRequest.command;
    expect(requestId).not.toBe(rootRequest.command.requestId);
    expect(target.mode).toBe("start");
    expect(input).toHaveLength(1);
    const text = input[0];

    if (text.type !== "text" || text.visibility !== "agent-only")
      throw new Error("Missing wait context");

    const context = explicitWaitContextSchema.parse(
      JSON.parse(text.text.slice(text.text.indexOf("\n") + 1)),
    );

    expect(context).toMatchObject({
      waitId,
      generation,
      status: "ready",
      nextStep: args.nextStep,
      missing: [],
      results: [
        {
          handle,
          outcome: "failed",
          resultRef: "terminal:" + job.id,
          summary: "Exit code " + exitCode + ". process-exit",
        },
      ],
    });
    const resumed = await run(resumedRequest, 2);

    if (isolatedPool && (await includedAccount(ctx)) !== account)
      throw new Error("Subscription changed during resume");
    expect(resumed.turnId).not.toBe(root.turnId);
    expect(resumed.completed.providerThreadId).toBe(providerThreadId);
    expect(resumed.completed.providerCheckpointId).toBeTruthy();
    expect(resumed.completed.providerCheckpointId).not.toBe(
      origin.providerTurnId,
    );
    expect(getAgentText(resumed.events).trim()).toBe(String(exitCode));
    expect(marks).toMatchObject([
      { turnId: root.turnId, waitId: null },
      { turnId: resumed.turnId, waitId, waitGeneration: generation },
    ]);
    expect(store.getWait(harness.db, waitId)).toMatchObject({
      generation,
      dispatchRequestId: requestId,
      explicitPhase: "closed",
      closedReason: "resumed",
    });
    expect(ctx.toolCalls).toHaveLength(1);
    expect(
      receipts.filter(({ event }) => event.type === "turn/input/accepted"),
    ).toHaveLength(2);
  } finally {
    try {
      await ctx.runtime.shutdown();
      await drain();
    } finally {
      cleanup(ctx);
    }
  }
}

let control: Promise<void> | undefined;

function verifyDisabledHandler() {
  control ??= disabledControl();

  return control;
}

it(
  "rejects a scripted yield when the coordinator handler is disabled",
  verifyDisabledHandler,
  60_000,
);

it.skipIf(!optedIn)(
  "confirms one real Codex yield and accepts one resumed result",
  async () => {
    await verifyDisabledHandler();
    await app.withTestHarness(runRealFixture);
  },
  240_000,
);
