import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  experimental_assembleCapturedThreadEvents as assembleEvents,
  experimental_createBridgeJsonRpcTestHarness as createHarness,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import { experimental_killAllChildrenForTests, handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";
import { createPoolReviewTrace } from "./pool-review-trace.js";

const appThreadId = "thr_review_owner";

const started = "item/autoApprovalReview/started";

const completed = "item/autoApprovalReview/completed";

const startedAtMs = 1_800_000_000_000;

const completedAtMs = startedAtMs + 350;

const session = {
  codexThreadId: "private-thread",
  openCodexTurnIds: new Set(["private-turn"]),
  codexThreadIdsByTurnId: new Map([["private-turn", "private-thread"]]),
};

const start = {
  threadId: session.codexThreadId,
  turnId: "private-turn",
  reviewId: "private-review",
  targetItemId: "private-item",
  startedAtMs,
  review: { status: "inProgress", rationale: "private-rationale" },
  action: { type: "command", command: "private-command", cwd: "private-cwd" },
};

const end = {
  ...start,
  completedAtMs,
  review: { status: "approved", rationale: "private-reason" },
  decisionSource: "agent",
};

function pooledEnv(
  claims: Record<string, unknown> = {},
  server = "http://127.0.0.1:12345",
) {
  const body = Buffer.from(
    JSON.stringify({
      actorUserId: "local-owner",
      hostId: "host-1",
      provider: "codex",
      purpose: "actor-codex-pool",
      sessionId: null,
      expiresAt: Date.now() + 86_400_000,
      ...claims,
    }),
  ).toString("base64url");

  const token = `run1.${body}.sig`;
  const hub = `${server}/api/v1/plugins/account-pool/http`;

  return {
    OMNYO_SERVER_URL: server,
    OMNYO_ACCOUNT_POOL_PARENT_URL: hub,
    OMNYO_ACCOUNT_POOL_PARENT_TOKEN: token,
    CODEX_OPENAI_BASE_URL: `${hub}/v1`,
    CODEX_POOL_AUTH_TOKEN: token,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("reports only a random review key, times and closed statuses without blocking the bridge", async () => {
  const envVars = pooledEnv();
  const options = { ...FULL_ACCESS_SESSION_OPTIONS, envVars };
  const workspace = await mkdtemp(join(tmpdir(), "omnyo-codex-review-"));
  const bridge = createHarness(handleLine);
  const post = vi.fn<typeof fetch>();
  let release!: (response: Response) => void;

  const blocked = new Promise<Response>((resolve) => {
    release = resolve;
  });

  post
    .mockReturnValueOnce(blocked)
    .mockRejectedValue(new Error("private-network-error"));
  vi.stubGlobal("fetch", post);

  try {
    const script = join(workspace, "script.json");

    const turn = {
      threadId: start.threadId,
      turn: { id: start.turnId, status: "inProgress" },
    };

    const finished = {
      ...turn,
      turn: { id: start.turnId, status: "completed" },
    };

    await writeFile(
      script,
      JSON.stringify({
        turns: [
          [
            { method: "turn/started", params: turn },
            { method: started, params: start },
            { method: completed, params: end },
            { method: "turn/completed", params: finished },
            { method: started, params: { ...start, reviewId: "after-turn" } },
          ],
        ],
      }),
    );
    stubFakeCodexAppServer(script);
    bridge.sendRequest(1, "thread/start", {
      threadId: appThreadId,
      cwd: workspace,
      instructionMode: "append",
      options,
    });
    const response = await bridge.waitForResponse(1);

    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(response.result);

    bridge.sendRequest(2, "turn/start", {
      threadId: appThreadId,
      providerThreadId,
      input: [{ type: "text", text: "Hello" }],
      clientRequestId: "creq_abcdefghjk",
      options,
    });
    expect((await bridge.waitForResponse(2)).error).toBeUndefined();
    await vi.waitFor(() =>
      expect(
        assembleEvents(bridge.messages, "codex").some(
          (e) => e.type === "turn/completed",
        ),
      ).toBe(true),
    );
    expect(JSON.stringify(bridge.messages)).not.toMatch(
      /private-(?:review|item|command|cwd|rationale|reason|network-error)/u,
    );
    expect(post).toHaveBeenCalledTimes(2);

    const bodies = post.mock.calls.map(([url, init]) => {
      expect(url).toBe(`${envVars.CODEX_OPENAI_BASE_URL}/review-trace`);
      expect(init).toMatchObject({
        method: "POST",
        redirect: "error",
        signal: expect.any(AbortSignal),
      });
      expect(init?.headers).toEqual({
        "content-type": "application/json",
        "x-omnyo-account-pool-token": envVars.CODEX_POOL_AUTH_TOKEN,
      });

      return JSON.parse(String(init?.body)) as unknown;
    });

    const { reviewKey } = z.object({ reviewKey: z.uuidv4() }).parse(bodies[0]);
    expect(bodies).toEqual([
      { reviewKey, phase: "started", startedAtMs, status: "inProgress" },
      {
        reviewKey,
        phase: "completed",
        startedAtMs,
        completedAtMs,
        status: "approved",
      },
    ]);
  } finally {
    release(new Response(null, { status: 503 }));
    await experimental_killAllChildrenForTests();
    bridge.restore();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("requires matching local hub markers and a live owner Codex run", () => {
  const env = pooledEnv();

  for (const candidate of [
    undefined,
    {},
    pooledEnv({}, "https://provider.invalid:443"),
    pooledEnv({}, "http://127.0.0.1:12345@provider.invalid:80"),
    { ...env, CODEX_OPENAI_BASE_URL: "https://provider.invalid/v1" },
    { ...env, CODEX_OPENAI_BASE_URL: `${env.CODEX_OPENAI_BASE_URL}?x=1` },
    { ...env, OMNYO_SERVER_URL: "http://127.0.0.1:12346" },
    { ...env, OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "" },
    { ...env, OMNYO_ACCOUNT_POOL_PARENT_URL: "" },
    {
      ...env,
      OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "invalid",
      CODEX_POOL_AUTH_TOKEN: "invalid",
    },
    pooledEnv({ provider: "claude" }),
    pooledEnv({ actorUserId: "member" }),
    pooledEnv({ expiresAt: 1 }),
    pooledEnv({ botRequestId: "bot" }),
    pooledEnv({ purpose: "model-list", sessionId: "model-list" }),
    pooledEnv({ purpose: "thread", sessionId: "other-thread" }),
  ]) {
    expect(createPoolReviewTrace(candidate, appThreadId)).toBeNull();
  }

  expect(createPoolReviewTrace(env, "team:other")).toBeNull();
});

it("rejects malformed, stale and unrelated notifications and isolates interleaved reviews", () => {
  const post = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 204 }));

  vi.stubGlobal("fetch", post);
  const env = pooledEnv({ purpose: undefined, sessionId: appThreadId });
  const trace = createPoolReviewTrace(env, appThreadId);

  if (!trace) throw new Error("Missing bound review trace");

  trace(started, null, session);
  trace(started, { ...start, threadId: "unrelated" }, session);
  trace(started, { ...start, turnId: "stale" }, session);
  trace(started, { ...start, reviewId: "" }, session);
  trace(started, { ...start, startedAtMs: -1 }, session);
  trace(started, end, session);
  trace(completed, start, session);
  trace(completed, { ...end, completedAtMs: startedAtMs - 1 }, session);
  trace(completed, { ...end, review: { status: "private-reason" } }, session);
  expect(post).not.toHaveBeenCalled();

  trace(started, start, session);
  trace(started, start, session);
  trace(started, { ...start, reviewId: "second" }, session);
  trace(
    completed,
    { ...end, reviewId: "second", review: { status: "timedOut" } },
    session,
  );
  trace(completed, { ...end, review: { status: "denied" } }, session);
  trace(completed, end, session);
  trace(started, start, session);
  trace(
    completed,
    { ...end, reviewId: "unpaired", review: { status: "aborted" } },
    session,
  );

  const rows = post.mock.calls.map(([, init]) =>
    z
      .object({ reviewKey: z.uuidv4(), status: z.string() })
      .parse(JSON.parse(String(init?.body))),
  );

  expect(rows.map((row) => row.status)).toEqual([
    "inProgress",
    "inProgress",
    "timedOut",
    "denied",
    "aborted",
  ]);
  expect(new Set(rows.map((row) => row.reviewKey)).size).toBe(3);
  expect(rows[1].reviewKey).toBe(rows[2].reviewKey);
  expect(rows[0].reviewKey).toBe(rows[3].reviewKey);
});
