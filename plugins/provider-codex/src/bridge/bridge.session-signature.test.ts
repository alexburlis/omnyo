import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@omnyo/plugin-sdk/provider-bridge/testing";
import { z } from "zod";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_signature_1";

const autoAskSessionOptions = {
  permissionMode: "auto",
  permissionScope: "workspace",
  approvalReviewer: "automatic",
  permissionEscalation: "ask",
} as const;

const autoDenySessionOptions = {
  ...autoAskSessionOptions,
  permissionEscalation: "deny",
} as const;

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;

let workspaceDir: string;

let requestLogPath: string;

let scriptPath: string;

let nextRequestId = 1;

type RpcParams = Parameters<typeof harness.sendRequest>[2];

const writeScript = (patch: Record<string, unknown> = {}) =>
  writeFileSync(scriptPath, JSON.stringify({ requestLogPath, ...patch }));

const send = (method: string, params: RpcParams) => {
  const id = nextRequestId++;

  harness.sendRequest(id, method, params);

  return id;
};

const rpc = async (method: string, params: RpcParams) => {
  const id = send(method, params);

  return harness.waitForResponse(id);
};

const replacedMessages = () =>
  harness.messages.filter((m) => m.method === "session/replaced");

const constructParams = (
  method: "thread/start" | "thread/resume" | "thread/fork",
  options: RpcParams,
  targetId?: string,
) => ({
  threadId: THREAD_ID,
  cwd: workspaceDir,
  instructionMode: "append",
  options,
  ...(method === "thread/resume" && targetId
    ? { providerThreadId: targetId }
    : {}),
  ...(method === "thread/fork" && targetId
    ? { sourceProviderThreadId: targetId }
    : {}),
});

async function startSession(options: RpcParams = FULL_ACCESS_SESSION_OPTIONS) {
  const started = await rpc(
    "thread/start",
    constructParams("thread/start", options),
  );

  expect(started.error).toBeUndefined();

  return z.object({ providerThreadId: z.string() }).parse(started.result)
    .providerThreadId;
}

const sendTurn = async (
  providerThreadId: string,
  options: RpcParams,
  text = "say hello",
  clientRequestId = `creq_${String(nextRequestId)
    .replaceAll("0", "a")
    .replaceAll("1", "b")
    .padStart(10, "2")}`,
) =>
  rpc("turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    clientRequestId,
    input: [{ type: "text", text, mentions: [] }],
    options,
  });

function recordedRequests() {
  const schema = z.object({
    method: z.string(),
    params: z.looseObject({ serviceTier: z.string().nullable().optional() }),
  });

  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => schema.parse(JSON.parse(line)));
}

beforeEach(() => {
  nextRequestId = 1;
  workspaceDir = mkdtempSync(join(tmpdir(), "omnyo-codex-signature-ws-"));
  requestLogPath = join(workspaceDir, "requests.jsonl");
  scriptPath = join(workspaceDir, "script.json");
  writeScript();
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  await rpc("thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "signature-cleanup",
    intent: "release",
    activeTurnId: null,
  }).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

it("keeps the constructed session for a turn whose options carry no envVars", async () => {
  const providerThreadId = await startSession({
    ...FULL_ACCESS_SESSION_OPTIONS,
    envVars: { PATH: "/usr/bin:/bin" },
  });

  const turn = await sendTurn(
    providerThreadId,
    { ...FULL_ACCESS_SESSION_OPTIONS },
    "say hello",
    "creq_signature2",
  );

  expect(turn.error).toBeUndefined();
  expect(turn.result).toBeDefined();
  expect(providerThreadId).not.toBe("");
  expect(turn.result).toBeDefined();
  expect(providerThreadId).not.toBe("");
  expect(replacedMessages()).toEqual([]);
}, 30_000);

it("passes contributed environment to Codex children without overriding their shell environment policy", async () => {
  vi.stubEnv("PATH", "/synthetic/trusted/bin");
  vi.stubEnv("HOME", "/synthetic/trusted/home");
  vi.stubEnv("NODE_OPTIONS", "--no-warnings");
  vi.stubEnv("OPENAI_API_KEY", "inherited");
  vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:1/trusted");
  vi.stubEnv("CODEX_TEST_CONTROL", "inherited");
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:2/trusted");
  vi.stubEnv("SSL_CERT_FILE", "/synthetic/trusted/certificate.pem");

  const processControls = {
    CODEX_TEST_CONTROL: "project",
    HTTPS_PROXY: "http://127.0.0.1:2/project",
    SSL_CERT_FILE: "/project/certificate.pem",
    PATH: "/project/bin",
    HOME: "/project/home",
    NODE_OPTIONS: "--invalid-project-loader",
    OPENAI_API_KEY: "project",
    OPENAI_BASE_URL: "http://127.0.0.1:1/project",
    OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND: "project-command",
    OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS: "invalid-project-args",
  };

  const launchLogPath = join(workspaceDir, "launches.jsonl");

  writeScript({ launchLogPath, captureTestEnvironment: true });

  const providerThreadId = await startSession({
    ...FULL_ACCESS_SESSION_OPTIONS,
    envVars: { ...processControls, PROJECT_FIXTURE_VALUE: "first" },
  });

  const turn = await sendTurn(
    providerThreadId,
    {
      ...FULL_ACCESS_SESSION_OPTIONS,
      envVars: { ...processControls, PROJECT_FIXTURE_VALUE: "second" },
    },
    "Continue",
    "creq_22222222aa",
  );

  expect(turn.error).toBeUndefined();
  expect(turn.result).toBeDefined();
  expect(providerThreadId).not.toBe("");

  const launches = readFileSync(launchLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) =>
      z
        .object({
          testEnvironment: z.object({
            PROJECT_FIXTURE_VALUE: z.string(),
            trustedProcessControls: z.record(z.string(), z.boolean()),
          }),
        })
        .parse(JSON.parse(line)),
    );

  expect(launches.map((l) => l.testEnvironment.PROJECT_FIXTURE_VALUE)).toEqual([
    "first",
    "second",
  ]);

  for (const launch of launches) {
    expect(launch.testEnvironment.trustedProcessControls).toEqual({
      path: true,
      home: true,
      loader: true,
      providerIdentity: true,
      providerEndpoint: true,
      providerNamespace: true,
      proxy: true,
      tls: true,
      launchOverrideAbsent: true,
    });
  }

  for (const request of recordedRequests().filter(
    (entry) =>
      entry.method === "thread/start" || entry.method === "thread/resume",
  )) {
    expect(request.params.config).not.toHaveProperty(
      "shell_environment_policy.set.PROJECT_FIXTURE_VALUE",
    );
  }
}, 30_000);

it("rebuilds the session only when a turn changes or removes an env var", async () => {
  const providerThreadId = await startSession({
    ...FULL_ACCESS_SESSION_OPTIONS,
    envVars: { OMNYO_TEST_SECRET: "original", OMNYO_TEST_REMOVED: "gone" },
  });

  const replacementsAfterTurn: number[] = [];

  const turnEnvVars: Record<string, string>[] = [
    { OMNYO_TEST_REMOVED: "gone", OMNYO_TEST_SECRET: "original" },
    { OMNYO_TEST_SECRET: "rotated", OMNYO_TEST_REMOVED: "gone" },
    { OMNYO_TEST_SECRET: "rotated" },
    { OMNYO_TEST_SECRET: "rotated" },
  ];

  for (const [index, envVars] of turnEnvVars.entries()) {
    const res = await sendTurn(
      providerThreadId,
      { ...FULL_ACCESS_SESSION_OPTIONS, envVars },
      "say hello",
      `creq_envswapxx${index + 2}`,
    );

    expect(res.error).toBeUndefined();
    replacementsAfterTurn.push(replacedMessages().length);
  }

  expect(replacementsAfterTurn).toEqual([0, 1, 2, 2]);

  const resumeConfigs = recordedRequests()
    .filter((r) => r.method === "thread/resume")
    .map((r) =>
      z.object({ config: z.record(z.string(), z.unknown()) }).parse(r.params),
    )
    .map(({ config }) =>
      Object.fromEntries(
        Object.entries(config).filter(([k]) =>
          k.startsWith("shell_environment_policy.set.OMNYO_TEST_"),
        ),
      ),
    );

  expect(resumeConfigs).toEqual([{}, {}]);
}, 30_000);

it("keeps an auto-reviewed session when only escalation intent changes", async () => {
  const providerThreadId = await startSession(autoAskSessionOptions);

  const turn = await sendTurn(
    providerThreadId,
    autoDenySessionOptions,
    "say hello",
    "creq_signature3",
  );

  expect(turn.error).toBeUndefined();
  expect(turn.result).toBeDefined();
  expect(providerThreadId).not.toBe("");
  expect(turn.result).toBeDefined();
  expect(providerThreadId).not.toBe("");
  expect(replacedMessages()).toEqual([]);
}, 30_000);

it("clears Fast for the next turn without replacing the session", async () => {
  const providerThreadId = await startSession({
    ...FULL_ACCESS_SESSION_OPTIONS,
    serviceTier: "fast",
  });

  for (const [index, serviceTier] of ["fast", "default", "fast"].entries()) {
    const res = await sendTurn(
      providerThreadId,
      { ...FULL_ACCESS_SESSION_OPTIONS, serviceTier },
      "say hello",
      `creq_tiertestx${index + 2}`,
    );

    expect(res.error).toBeUndefined();
    expect(recordedRequests().at(-1)).toEqual({
      method: "turn/start",
      params: expect.objectContaining({
        serviceTier: serviceTier === "default" ? null : "fast",
      }),
    });
  }

  expect(replacedMessages()).toEqual([]);
}, 30_000);

it.each(["start", "resume", "fork"] as const)(
  "sends an explicit default reset when constructing a %s session",
  async (kind) => {
    const method = `thread/${kind}` as const;

    const res = await rpc(
      method,
      constructParams(
        method,
        { ...FULL_ACCESS_SESSION_OPTIONS, serviceTier: "default" },
        "provider-fast",
      ),
    );

    expect(res.error).toBeUndefined();
    expect(recordedRequests()).toContainEqual({
      method,
      params: expect.objectContaining({ serviceTier: null }),
    });
  },
  30_000,
);

it.each([
  {
    before: FULL_ACCESS_SESSION_OPTIONS,
    after: autoAskSessionOptions,
    sandbox: "workspaceWrite",
    beforeResponse: false,
    compaction: true,
  },
  {
    before: FULL_ACCESS_SESSION_OPTIONS,
    after: autoAskSessionOptions,
    sandbox: "workspaceWrite",
    beforeResponse: false,
    compaction: false,
  },
  {
    before: FULL_ACCESS_SESSION_OPTIONS,
    after: autoAskSessionOptions,
    sandbox: "workspaceWrite",
    beforeResponse: true,
    compaction: false,
  },
  {
    before: autoAskSessionOptions,
    after: FULL_ACCESS_SESSION_OPTIONS,
    sandbox: "dangerFullAccess",
    beforeResponse: false,
    compaction: false,
  },
])(
  "applies $sandbox before steering (start response pending: $beforeResponse, initial compaction: $compaction)",
  async ({ before, after, sandbox, beforeResponse, compaction }) => {
    if (compaction) {
      vi.stubEnv("FAKE_CODEX_COMPACTION_MODE", "wait-for-interrupt");
    }

    writeScript({ startResponseDelayMs: beforeResponse ? 2000 : 0 });
    const providerThreadId = await startSession(before);

    const turnReqId = send("turn/start", {
      threadId: THREAD_ID,
      providerThreadId,
      clientRequestId: "creq_permstart2",
      input: compaction
        ? [
            {
              type: "text",
              text: "/compact",
              mentions: [
                {
                  start: 0,
                  end: 8,
                  resource: {
                    kind: "command",
                    trigger: "/",
                    name: "compact",
                    source: "command",
                    origin: "builtin",
                    label: "compact",
                    argumentHint: null,
                  },
                },
              ],
            },
          ]
        : [{ type: "text", text: "/wait-for-interrupt", mentions: [] }],
      options: before,
    });

    if (!beforeResponse) {
      expect((await harness.waitForResponse(turnReqId)).error).toBeUndefined();
    }

    await vi.waitFor(() =>
      expect(harness.messages).toContainEqual(
        expect.objectContaining({
          method: "thread/delta",
          params: expect.objectContaining({
            deltas: expect.arrayContaining([
              expect.objectContaining({ kind: "turn.open" }),
            ]),
          }),
        }),
      ),
    );

    if (beforeResponse) {
      expect(harness.messages.some((m) => m.id === turnReqId)).toBe(false);
    }

    const steerRes = await rpc("turn/steer", {
      threadId: THREAD_ID,
      providerThreadId,
      expectedTurnId: "turn-fx-1",
      clientRequestId: "creq_permsteer2",
      input: [
        {
          type: "text",
          text: "Continue with the new permissions",
          mentions: [],
        },
      ],
      options: after,
    });

    expect(steerRes.error).toBeUndefined();
    expect(replacedMessages()).toEqual([]);
    const requests = recordedRequests();
    expect(requests.filter((e) => e.method === "turn/steer")).toEqual([]);
    expect(requests.filter((e) => e.method === "turn/interrupt")).toHaveLength(
      1,
    );
    expect(
      requests.filter((e) => e.method === "turn/start").at(-1)?.params,
    ).toMatchObject({
      threadId: providerThreadId,
      sandboxPolicy: { type: sandbox },
    });
  },
  30_000,
);

it("applies follow-up permission changes in both directions without replacing the app-server", async () => {
  const providerThreadId = await startSession(FULL_ACCESS_SESSION_OPTIONS);

  for (const [index, tc] of [
    {
      options: autoAskSessionOptions,
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandbox: "workspaceWrite",
    },
    {
      options: FULL_ACCESS_SESSION_OPTIONS,
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandbox: "dangerFullAccess",
    },
    {
      options: {
        ...autoAskSessionOptions,
        permissionMode: "accept-edits",
        approvalReviewer: "user",
        permissionEscalation: "deny",
      },
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandbox: "workspaceWrite",
    },
  ].entries()) {
    const res = await sendTurn(
      providerThreadId,
      tc.options,
      "say hello",
      `creq_permtestx${index + 2}`,
    );

    expect(res.error).toBeUndefined();
    expect(recordedRequests().at(-1)).toMatchObject({
      method: "turn/start",
      params: {
        approvalPolicy: tc.approvalPolicy,
        approvalsReviewer: tc.approvalsReviewer,
        sandboxPolicy: { type: tc.sandbox },
      },
    });
  }

  expect(providerThreadId).not.toBe("");
  expect(replacedMessages()).toEqual([]);
  expect(
    recordedRequests().filter((r) => r.method === "initialize"),
  ).toHaveLength(1);
}, 30_000);

it.each([
  ["thread/start", true],
  ["thread/resume", true],
  ["thread/fork", true],
  ["thread/start", false],
  ["thread/resume", false],
  ["thread/fork", false],
] as const)(
  "pins %s to the canonical provider only for explicit pool routing (%s)",
  async (method, pooled) => {
    const originalNativeId = "opaque-source-bb-account-pool-v1";

    writeScript({
      threadReadResults: {
        [originalNativeId]: {
          id: originalNativeId,
          modelProvider: "omnyo-account-pool",
        },
      },
    });

    const res = await rpc(
      method,
      constructParams(
        method,
        {
          ...FULL_ACCESS_SESSION_OPTIONS,
          envVars: {
            CODEX_OPENAI_BASE_URL: pooled ? "http://127.0.0.1:1/v1" : "",
            CODEX_POOL_AUTH_TOKEN: pooled ? "synthetic-pool-token" : "",
          },
        },
        originalNativeId,
      ),
    );

    expect(res.error).toBeUndefined();
    const requests = recordedRequests();
    expect(
      requests.find((r) => r.method === "initialize")?.params,
    ).toMatchObject({ clientInfo: { name: "omnyo" } });
    const construction = requests.filter((r) => r.method === method);
    expect(construction).toHaveLength(1);
    expect(construction[0]?.params?.modelProvider).toBe(
      pooled ? "omnyo-account-pool" : undefined,
    );

    if (pooled) {
      expect(construction[0]?.params).toMatchObject({
        config: { model_provider: "omnyo-account-pool" },
      });
    } else {
      expect(construction[0]?.params).not.toHaveProperty(
        "config.model_provider",
      );
    }

    if (method !== "thread/start") {
      expect(construction[0]?.params).toHaveProperty(
        "threadId",
        originalNativeId,
      );
    }
  },
);

it.each([
  { name: "unset Codex network config", script: {}, networkAccess: true },
  {
    name: "Codex config turning network off",
    script: {
      configRead: {
        config: { sandbox_workspace_write: { network_access: false } },
        origins: {
          "sandbox_workspace_write.network_access": {
            name: { type: "user", file: "/home/user/.codex/config.toml" },
          },
        },
      },
    },
    networkAccess: false,
  },
  {
    name: "admin requirements managing only the network",
    script: {
      configRequirementsRead: { requirements: { network: { enabled: false } } },
    },
    networkAccess: false,
  },
])(
  "sends workspace turns the network access resolved from $name",
  async ({ script, networkAccess }) => {
    writeScript(script);
    const providerThreadId = await startSession(autoAskSessionOptions);

    const turn = await sendTurn(
      providerThreadId,
      autoAskSessionOptions,
      "say hello",
      "creq_netwrkaccs",
    );

    expect(turn.error).toBeUndefined();
    expect(turn.result).toBeDefined();
    expect(providerThreadId).not.toBe("");
    const requests = recordedRequests();
    expect(requests.find((e) => e.method === "config/read")?.params).toEqual({
      cwd: workspaceDir,
    });
    expect(
      requests.filter((e) => e.method === "turn/start").at(-1)?.params,
    ).toMatchObject({
      sandboxPolicy: { type: "workspaceWrite", networkAccess },
    });
  },
  30_000,
);

it("fails visibly when Codex sandbox configuration cannot be read", async () => {
  writeScript({ configReadError: true });

  const res = await rpc(
    "thread/start",
    constructParams("thread/start", autoAskSessionOptions),
  );

  expect(res.error?.message).toContain("Configuration read unavailable");
  expect(recordedRequests().some((e) => e.method === "thread/start")).toBe(
    false,
  );
});

it.each(["thread/start", "thread/resume", "thread/fork"] as const)(
  "preserves a read-only named profile through %s and turn/start",
  async (method) => {
    writeScript({
      configRead: { config: { default_permissions: ":read-only" } },
      permissionProfileListPages: {
        first: {
          data: [{ id: ":danger-full-access", allowed: false }],
          nextCursor: "second",
        },
        second: {
          data: [{ id: ":read-only", allowed: true }],
          nextCursor: null,
        },
      },
    });

    const res = await rpc(
      method,
      constructParams(method, autoAskSessionOptions, "native-profile"),
    );

    expect(res.error).toBeUndefined();

    const { providerThreadId } = z
      .object({ providerThreadId: z.string() })
      .parse(res.result);

    const turn = await sendTurn(
      providerThreadId,
      autoAskSessionOptions,
      "Inspect files",
      "creq_22222222ab",
    );

    expect(turn.error).toBeUndefined();
    expect(turn.result).toBeDefined();
    expect(providerThreadId).not.toBe("");

    for (const req of recordedRequests().filter(
      (e) => e.method === method || e.method === "turn/start",
    )) {
      expect(req.params).toMatchObject({ permissions: ":read-only" });
      expect(req.params).not.toHaveProperty("sandbox");
      expect(req.params).not.toHaveProperty("sandboxPolicy");
    }

    expect(
      recordedRequests()
        .filter((e) => e.method === "permissionProfile/list")
        .map((e) => e.params),
    ).toEqual([{ cwd: workspaceDir }, { cwd: workspaceDir, cursor: "second" }]);
  },
);

it("allows explicitly requested full access when only the full profile is permitted", async () => {
  writeScript({
    configRequirementsRead: {
      requirements: {
        defaultPermissions: ":danger-full-access",
        allowedPermissionProfiles: {
          ":workspace": false,
          ":danger-full-access": true,
        },
      },
    },
    permissionProfileList: {
      data: [
        { id: ":workspace", allowed: false },
        { id: ":danger-full-access", allowed: true },
      ],
    },
  });
  const providerThreadId = await startSession(FULL_ACCESS_SESSION_OPTIONS);
  expect(providerThreadId).not.toBe("");
  expect(
    recordedRequests().find((e) => e.method === "thread/start")?.params,
  ).toMatchObject({ permissions: ":danger-full-access" });
});

function writeProfileScript(fullAccessAllowed: boolean): void {
  writeScript({
    configRequirementsRead: {
      requirements: {
        defaultPermissions: "sandboxed",
        allowedPermissionProfiles: {
          sandboxed: true,
          ":danger-full-access": fullAccessAllowed,
        },
      },
    },
    permissionProfileList: {
      data: [
        { id: ":workspace", allowed: false },
        { id: ":danger-full-access", allowed: fullAccessAllowed },
        { id: "sandboxed", allowed: true },
      ],
    },
  });
}

it("runs workspace and full-access turns under Codex permission profiles required by the admin", async () => {
  writeProfileScript(true);
  const providerThreadId = await startSession(autoAskSessionOptions);

  for (const options of [autoAskSessionOptions, FULL_ACCESS_SESSION_OPTIONS]) {
    expect((await sendTurn(providerThreadId, options)).error).toBeUndefined();
  }

  const requests = recordedRequests();
  const threadStart = requests.find((e) => e.method === "thread/start");
  expect(threadStart?.params).toMatchObject({ permissions: "sandboxed" });
  expect(threadStart?.params).not.toHaveProperty("sandbox");
  const turns = requests.filter((e) => e.method === "turn/start");
  expect(turns.map((e) => e.params.permissions)).toEqual([
    "sandboxed",
    ":danger-full-access",
  ]);
  expect(turns.some((e) => "sandboxPolicy" in e.params)).toBe(false);
}, 30_000);

it("rejects a full-access thread when Codex requirements disallow full access", async () => {
  writeProfileScript(false);

  const started = await rpc(
    "thread/start",
    constructParams("thread/start", FULL_ACCESS_SESSION_OPTIONS),
  );

  expect(started.result).toBeUndefined();
  expect(started.error?.message).toContain(
    "Codex requirements on this machine do not allow full access",
  );
  expect(recordedRequests().filter((e) => e.method === "thread/start")).toEqual(
    [],
  );
  expect(replacedMessages()).toEqual([]);
}, 30_000);

const SAVED_NATIVE_ID = "00000000-0000-4000-8000-000000000041";

function savedPoolFixture(originator = "bb") {
  const codexHome = join(workspaceDir, "native-home");
  const nativePath = join(codexHome, "sessions", "original.jsonl");
  const launchLogPath = join(workspaceDir, "launches.jsonl");
  const processLogPath = join(workspaceDir, "processes.log");

  mkdirSync(join(codexHome, "sessions"), { recursive: true });
  vi.stubEnv("CODEX_HOME", codexHome);
  const configPath = join(codexHome, "config.toml");
  const config = 'model = "fixture-model"\n';

  writeFileSync(configPath, config);

  const header = {
    type: "session_meta",
    payload: {
      id: SAVED_NATIVE_ID,
      session_id: SAVED_NATIVE_ID,
      model_provider: "bb-account-pool",
      originator,
      cli_version: "0.166.0",
      source: "vscode",
      cwd: workspaceDir,
      runtime_workspace_roots: [workspaceDir],
    },
  };

  const original =
    JSON.stringify(header) +
    '\n{"type":"fixture-original-payload","value":"opaque-bb-input"}\n';

  writeFileSync(nativePath, original);

  const metadata = {
    id: SAVED_NATIVE_ID,
    sessionId: SAVED_NATIVE_ID,
    modelProvider: "bb-account-pool",
    path: nativePath,
    cwd: workspaceDir,
    cliVersion: "0.166.0",
    source: "vscode",
    forkedFromId: null,
    parentThreadId: null,
  };

  const configure = (
    patch: Record<string, unknown> = {},
    scriptPatch: Record<string, unknown> = {},
  ) =>
    writeScript({
      launchLogPath,
      processLogPath,
      threadReadResults: { [SAVED_NATIVE_ID]: { ...metadata, ...patch } },
      ...scriptPatch,
    });

  configure();

  const options = {
    ...FULL_ACCESS_SESSION_OPTIONS,
    envVars: {
      CODEX_OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
      CODEX_POOL_AUTH_TOKEN: "synthetic-fixture-capability",
    },
  };

  return {
    nativePath,
    launchLogPath,
    processLogPath,
    configPath,
    config,
    header,
    original,
    configure,
    options,
  };
}

const poolFixtureLaunches = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) =>
      z
        .object({ pid: z.number(), args: z.array(z.string()) })
        .parse(JSON.parse(line)),
    );

it.each(["bb", "bb_composer_predictions"])(
  "resumes an owned V1 native provider with %s origin without rewriting original bytes",
  async (originator) => {
    const fixture = savedPoolFixture(originator);

    const res = await rpc(
      "thread/resume",
      constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
    );

    expect(res.error).toBeUndefined();
    expect(res.result).toMatchObject({ providerThreadId: SAVED_NATIVE_ID });

    expect(
      recordedRequests().filter((r) => r.method === "thread/resume"),
    ).toEqual([
      {
        method: "thread/resume",
        params: expect.objectContaining({
          threadId: SAVED_NATIVE_ID,
          modelProvider: "bb-account-pool",
          config: expect.objectContaining({
            model_provider: "bb-account-pool",
          }),
        }),
      },
    ]);
    const launches = poolFixtureLaunches(fixture.launchLogPath);
    expect(launches).toHaveLength(2);
    expect(launches[0]?.args).toContain('model_provider="omnyo-account-pool"');
    expect(launches[1]?.args).toContain('model_provider="bb-account-pool"');
    expect(launches[1]?.args).toContain(
      'model_providers.bb-account-pool.base_url="http://127.0.0.1:1/v1"',
    );
    expect(launches[1]?.args).toContain(
      'model_providers.bb-account-pool.env_http_headers.x-omnyo-account-pool-token="CODEX_POOL_AUTH_TOKEN"',
    );
    expect(
      launches[1]?.args.some((a) =>
        a.startsWith("model_providers.omnyo-account-pool."),
      ),
    ).toBe(false);
    expect(
      recordedRequests()
        .filter((r) => r.method === "initialize")
        .every(
          (r) =>
            z
              .object({ clientInfo: z.object({ name: z.literal("omnyo") }) })
              .safeParse(r.params).success,
        ),
    ).toBe(true);
    expect(
      recordedRequests().filter((r) => r.method === "thread/read"),
    ).toEqual([
      {
        method: "thread/read",
        params: { threadId: SAVED_NATIVE_ID, includeTurns: false },
      },
    ]);

    const lifecycle = readFileSync(fixture.processLogPath, "utf8")
      .trim()
      .split("\n");

    const reader = launches[0]?.pid,
      resumed = launches[1]?.pid;

    expect(
      lifecycle.findIndex((row) => row.startsWith(`exit:${reader}:`)),
    ).toBeLessThan(
      lifecycle.findIndex((row) => row.startsWith(`spawn:${resumed}:`)),
    );
    expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
    expect(readFileSync(fixture.configPath, "utf8")).toBe(fixture.config);
  },
  30_000,
);

it.each([
  "unknown-provider",
  "foreign-origin",
  "different-native-id",
  "different-session-id",
  "different-cli-metadata",
  "different-parent-link",
  "malformed-first-line",
  "missing-first-line",
  "oversized-first-line",
  "foreign-history-root",
] as const)(
  "refuses V1 native admission before construction for %s",
  async (failure) => {
    const fixture = savedPoolFixture();
    const differentId = "00000000-0000-4000-8000-000000000042";

    if (failure === "unknown-provider") {
      fixture.configure({ modelProvider: "unowned-provider" });
    } else if (failure === "foreign-origin") {
      fixture.header.payload.originator = "foreign-client";
    } else if (failure === "different-native-id") {
      fixture.header.payload.id = differentId;
    } else if (failure === "different-session-id") {
      fixture.header.payload.session_id = differentId;
    } else if (failure === "different-cli-metadata") {
      fixture.header.payload.cli_version = "0.163.0";
    } else if (failure === "different-parent-link") {
      fixture.configure({ parentThreadId: differentId });
    } else if (failure === "malformed-first-line") {
      writeFileSync(fixture.nativePath, "{invalid-native-metadata}\n");
    } else if (failure === "missing-first-line") {
      writeFileSync(fixture.nativePath, "");
    } else if (failure === "oversized-first-line") {
      writeFileSync(fixture.nativePath, " ".repeat(1024 * 1024 + 1) + "\n");
    } else if (failure === "foreign-history-root") {
      const foreign = join(workspaceDir, "outside-native-home.jsonl");

      writeFileSync(foreign, fixture.original);
      fixture.configure({ path: foreign });
    }

    if (
      [
        "foreign-origin",
        "different-native-id",
        "different-session-id",
        "different-cli-metadata",
      ].includes(failure)
    ) {
      writeFileSync(fixture.nativePath, JSON.stringify(fixture.header) + "\n");
    }

    const original = readFileSync(fixture.nativePath);

    const res = await rpc(
      "thread/resume",
      constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
    );

    expect(res.error).toBeDefined();
    expect(
      recordedRequests().filter((r) =>
        ["thread/start", "thread/resume", "thread/fork", "turn/start"].includes(
          r.method,
        ),
      ),
    ).toEqual([]);
    expect(poolFixtureLaunches(fixture.launchLogPath)).toHaveLength(1);
    expect(readFileSync(fixture.nativePath)).toEqual(original);
    expect(readFileSync(fixture.configPath, "utf8")).toBe(fixture.config);
  },
  30_000,
);

it("refuses an original V1 native fork without emitting an old-provider new identity", async () => {
  const fixture = savedPoolFixture();

  const res = await rpc(
    "thread/fork",
    constructParams("thread/fork", fixture.options, SAVED_NATIVE_ID),
  );

  expect(res.error?.message).toContain("cannot be forked");
  expect(recordedRequests().some((r) => r.method === "thread/fork")).toBe(
    false,
  );
  expect(poolFixtureLaunches(fixture.launchLogPath)).toHaveLength(1);
  expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
});

it("reuses the canonical native connection for a current saved provider", async () => {
  const fixture = savedPoolFixture();
  fixture.configure({ modelProvider: "omnyo-account-pool", path: null });

  const res = await rpc(
    "thread/resume",
    constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
  );

  expect(res.error).toBeUndefined();
  expect(poolFixtureLaunches(fixture.launchLogPath)).toHaveLength(1);
  expect(
    recordedRequests().find((r) => r.method === "thread/resume")?.params,
  ).toMatchObject({ modelProvider: "omnyo-account-pool" });
  expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
});

it("forks a default-provider native session into the pool route without touching the original", async () => {
  const fixture = savedPoolFixture("codex-tui");
  fixture.configure({ modelProvider: "openai", path: null });

  const res = await rpc(
    "thread/fork",
    constructParams("thread/fork", fixture.options, SAVED_NATIVE_ID),
  );

  expect(res.error).toBeUndefined();
  expect(
    recordedRequests().find((r) => r.method === "thread/fork")?.params,
  ).toMatchObject({
    threadId: SAVED_NATIVE_ID,
    modelProvider: "omnyo-account-pool",
    config: { model_provider: "omnyo-account-pool" },
  });
  expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
});

it.each([
  ["thread/resume", "openai"],
  ["thread/fork", "custom-endpoint"],
] as const)(
  "still refuses %s of a %s session while the pool routes Codex",
  async (method, modelProvider) => {
    const fixture = savedPoolFixture("codex-tui");
    fixture.configure({ modelProvider, path: null });

    const res = await rpc(
      method,
      constructParams(method, fixture.options, SAVED_NATIVE_ID),
    );

    expect(res.error?.message).toContain(
      "does not match the configured Account Pool route",
    );
    expect(recordedRequests().some((r) => r.method === method)).toBe(false);
    expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
  },
);

it("keeps V1 provider admission on the existing session rebuild path", async () => {
  const fixture = savedPoolFixture();
  expect(
    (
      await rpc(
        "thread/resume",
        constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
      )
    ).error,
  ).toBeUndefined();
  expect(
    (
      await sendTurn(
        SAVED_NATIVE_ID,
        { ...fixture.options, providerOptions: { memoryEnabled: false } },
        "fixture-only turn",
        "creq_finitev222",
      )
    ).error,
  ).toBeUndefined();

  const resumes = recordedRequests().filter(
    (r) => r.method === "thread/resume",
  );

  expect(resumes).toHaveLength(2);
  expect(
    resumes.every(
      (r) =>
        z
          .object({
            threadId: z.literal(SAVED_NATIVE_ID),
            modelProvider: z.literal("bb-account-pool"),
          })
          .safeParse(r.params).success,
    ),
  ).toBe(true);
  expect(poolFixtureLaunches(fixture.launchLogPath)).toHaveLength(4);
  expect(replacedMessages()).toEqual([
    expect.objectContaining({
      params: expect.objectContaining({
        providerThreadId: SAVED_NATIVE_ID,
        contextLost: false,
      }),
    }),
  ]);
  expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
});

it("stops V1 metadata admission before a released session can install a native writer", async () => {
  const fixture = savedPoolFixture();
  fixture.configure({}, { threadReadDelayMs: 2000 });

  const resumeReq = send(
    "thread/resume",
    constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
  );

  await vi.waitFor(
    () => {
      expect(recordedRequests().some((r) => r.method === "thread/read")).toBe(
        true,
      );
    },
    { timeout: 3000 },
  );
  expect(
    (
      await rpc("thread/stop", {
        threadId: THREAD_ID,
        providerThreadId: SAVED_NATIVE_ID,
        intent: "release",
        activeTurnId: null,
      })
    ).error,
  ).toBeUndefined();
  expect((await harness.waitForResponse(resumeReq)).error).toBeDefined();
  expect(poolFixtureLaunches(fixture.launchLogPath)).toHaveLength(1);
  expect(recordedRequests().some((r) => r.method === "thread/resume")).toBe(
    false,
  );
  expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
});

it.each([true, false])(
  "does not carry V1 provider admission into a fresh session (pooled: %s)",
  async (pooled) => {
    const fixture = savedPoolFixture();
    expect(
      (
        await rpc(
          "thread/resume",
          constructParams("thread/resume", fixture.options, SAVED_NATIVE_ID),
        )
      ).error,
    ).toBeUndefined();
    await startSession(
      pooled
        ? fixture.options
        : {
            ...FULL_ACCESS_SESSION_OPTIONS,
            envVars: { CODEX_OPENAI_BASE_URL: "", CODEX_POOL_AUTH_TOKEN: "" },
          },
    );
    const launches = poolFixtureLaunches(fixture.launchLogPath);
    expect(launches).toHaveLength(3);
    expect(
      launches.at(-1)?.args.some((a) => a.includes("bb-account-pool")),
    ).toBe(false);

    const started = recordedRequests().find((r) => r.method === "thread/start");
    expect(started?.params).toMatchObject(
      pooled ? { modelProvider: "omnyo-account-pool" } : {},
    );

    if (!pooled) {
      expect(started?.params).not.toHaveProperty("modelProvider");
    }

    expect(
      recordedRequests().filter((r) => r.method === "thread/read"),
    ).toHaveLength(1);
    expect(readFileSync(fixture.nativePath, "utf8")).toBe(fixture.original);
  },
);

it.each(["root", "child"])("changes speed with %s turns", async (mode) => {
  writeScript({ interruptQueueMode: mode });
  const providerThreadId = await startSession();
  expect(
    (
      await sendTurn(
        providerThreadId,
        FULL_ACCESS_SESSION_OPTIONS,
        "keep working",
        "creq_speedstart",
      )
    ).error,
  ).toBeUndefined();

  for (const serviceTier of ["fast", "ultrafast", "default"]) {
    const res = await rpc("thread/speed/set", {
      threadId: THREAD_ID,
      providerThreadId,
      serviceTier,
    });

    expect(res.error).toBeUndefined();
    expect(recordedRequests().slice(-2)).toEqual([
      {
        method: "thread/settings/update",
        params: {
          threadId: providerThreadId,
          serviceTier: serviceTier === "default" ? null : serviceTier,
        },
      },
      {
        method: "turn/settings/update",
        params: {
          threadId: providerThreadId,
          turnId: "turn-fx-1",
          serviceTier: serviceTier === "default" ? null : serviceTier,
        },
      },
    ]);
  }

  expect(
    recordedRequests().filter((r) => r.method === "turn/start"),
  ).toHaveLength(1);
  expect(recordedRequests().some((r) => r.method === "turn/interrupt")).toBe(
    false,
  );
  expect(replacedMessages()).toEqual([]);
});

it("sends reasoning effort on turn/start without rebuilding, rebuilds only when clearing it, and rejects unsupported effort without breaking the session", async () => {
  const providerThreadId = await startSession({
    ...FULL_ACCESS_SESSION_OPTIONS,
  });

  const effortSequence = ["low", "high", "ultra", "low"] as const;

  for (const [index, reasoningLevel] of effortSequence.entries()) {
    const res = await sendTurn(
      providerThreadId,
      { ...FULL_ACCESS_SESSION_OPTIONS, reasoningLevel },
      "say hello",
      `creq_effrtx222${index + 2}`,
    );

    expect(res.error).toBeUndefined();
    expect(recordedRequests().at(-1)).toMatchObject({
      method: "turn/start",
      params: { effort: reasoningLevel },
    });
  }

  expect(replacedMessages()).toEqual([]);
  expect(
    recordedRequests().filter((r) => r.method === "thread/resume"),
  ).toHaveLength(0);
  expect(
    recordedRequests().filter((r) => r.method === "initialize"),
  ).toHaveLength(1);

  const unsupported = await sendTurn(
    providerThreadId,
    { ...FULL_ACCESS_SESSION_OPTIONS, reasoningLevel: "ultracode" },
    "should reject",
    "creq_effrtbad22",
  );

  expect(unsupported.error?.message).toContain(
    "Codex does not support the ultracode reasoning level.",
  );
  expect(replacedMessages()).toEqual([]);

  const cleared = await sendTurn(
    providerThreadId,
    { ...FULL_ACCESS_SESSION_OPTIONS },
    "back to default",
    "creq_effrtc2r22",
  );

  expect(cleared.error).toBeUndefined();
  expect(replacedMessages()).toHaveLength(1);
  expect(
    recordedRequests().filter((r) => r.method === "thread/resume"),
  ).toHaveLength(1);
  expect(recordedRequests().at(-1)?.params).not.toHaveProperty("effort");
}, 30_000);

it.each([
  {
    method: "thread/start",
    userAgent: "omnyo/0.145.0 (Linux; x86_64)",
    modern: true,
  },
  {
    method: "thread/resume",
    userAgent: "omnyo/0.169.0 (Mac OS 27.2.1; arm64)",
    modern: true,
  },
  {
    method: "thread/fork",
    userAgent: "omnyo/0.145.0 (Linux; x86_64)",
    modern: true,
  },
  {
    method: "thread/start",
    userAgent: "omnyo/0.145.0-alpha.1 (Linux; x86_64)",
    modern: false,
  },
  { method: "thread/resume", userAgent: undefined, modern: false },
] as const)(
  "$method selects compatible subagent configuration for $userAgent",
  async ({ method, userAgent, modern }) => {
    writeScript({ initializeResult: { userAgent } });

    const res = await rpc(
      method,
      constructParams(
        method,
        {
          ...FULL_ACCESS_SESSION_OPTIONS,
          providerOptions: { providerSubagentsEnabled: false },
        },
        "existing-thread",
      ),
    );

    expect(res.error).toBeUndefined();
    const request = recordedRequests().find((e) => e.method === method);

    const { config } = z
      .object({ config: z.record(z.string(), z.unknown()) })
      .parse(request?.params);

    expect(
      Object.fromEntries(
        Object.entries(config).filter(
          ([k]) =>
            k.startsWith("features.multi_agent") || k === "agents.enabled",
        ),
      ),
    ).toEqual(
      modern
        ? { "agents.enabled": false, "features.multi_agent_v2": false }
        : {
            "features.multi_agent": false,
            "features.multi_agent_v2.max_concurrent_threads_per_session": 1,
          },
    );
  },
  30_000,
);

it("does not rebuild a pooled session when actor-codex-pool token expiry refreshes", async () => {
  const makePoolToken = (expiresAt: number, sig: string) =>
    `run1.${Buffer.from(
      JSON.stringify({
        actorUserId: "local-owner",
        hostId: "host-1",
        provider: "codex",
        purpose: "actor-codex-pool",
        sessionId: null,
        expiresAt,
      }),
    ).toString("base64url")}.${sig}`;

  const farExpiry = Date.now() + 24 * 60 * 60 * 1_000;
  const laterExpiry = farExpiry + 12 * 60 * 60 * 1_000;

  const optsWithToken = (token: string) => ({
    ...FULL_ACCESS_SESSION_OPTIONS,
    envVars: {
      CODEX_OPENAI_BASE_URL:
        "http://127.0.0.1:38886/api/v1/plugins/account-pool/http/v1",
      CODEX_POOL_AUTH_TOKEN: token,
    },
  });

  const providerThreadId = await startSession(
    optsWithToken(makePoolToken(farExpiry, "A".repeat(43))),
  );

  const turn = await sendTurn(
    providerThreadId,
    optsWithToken(makePoolToken(laterExpiry, "B".repeat(43))),
  );

  expect(turn.error).toBeUndefined();
  expect(replacedMessages()).toHaveLength(0);
  expect(
    recordedRequests().filter((entry) => entry.method === "thread/resume"),
  ).toHaveLength(0);
}, 30_000);
