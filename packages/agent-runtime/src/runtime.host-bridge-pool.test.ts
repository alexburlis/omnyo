import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ignoredJsonRpcResultSchema,
  PROVIDER_TOOL_CALL_CANCELLED_METHOD,
  sendJsonRpcRequest,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canPoolBridgeLaunchOnHost,
  hostBridgePoolKey,
  providerProcessKey,
  bridgeLaunchProcessKey,
} from "./bridge-launch-process-key.js";
import {
  HostProviderBridgePool,
  RuntimeProviderProcessManager,
} from "./runtime-provider-process.js";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeScratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);

  return dir;
}

function makeBridgeLaunch(
  pluginId: string,
  artifactPath: string,
  dataDir: string,
): AgentRuntimeBridgeLaunch {
  return {
    pluginId,
    dataDir,
    envPassthrough: [],
    capabilities: {
      fork: "none",
      permissionModes: ["auto"],
      providerInstallation: false,
      supportsServiceTier: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
    },
    providerOptions: {},
    source: {
      kind: "artifact",
      digest: "0123456789abcdef0123456789abcdef",
      artifactPath,
    },
  };
}

describe("host bridge pool keys", () => {
  it("allowlists only verified first-party provider plugins", () => {
    expect(canPoolBridgeLaunchOnHost({ pluginId: "provider-codex" })).toBe(
      true,
    );
    expect(
      canPoolBridgeLaunchOnHost({ pluginId: "provider-claude-code" }),
    ).toBe(true);
    expect(
      canPoolBridgeLaunchOnHost({ pluginId: "omnyo--provider-acp-next" }),
    ).toBe(true);
    expect(canPoolBridgeLaunchOnHost({ pluginId: "provider-pi" })).toBe(true);
    expect(canPoolBridgeLaunchOnHost({ pluginId: "third-party-plugin" })).toBe(
      false,
    );
  });

  it("changes pool key when env, generation, confinement, or skillRoots change", () => {
    const base = {
      bridgeBundleDir: undefined,
      bridgeLaunch: makeBridgeLaunch(
        "provider-claude-code",
        "/tmp/a.mjs",
        "/tmp/data",
      ),
      confinementKey: "none",
      env: { PATH: "/usr/bin" },
      providerId: "claude-code",
      resolvedEnvPassthrough: {},
      shellEnvGeneration: 1,
      skillRoots: [],
    };

    const k0 = hostBridgePoolKey(base);
    expect(hostBridgePoolKey({ ...base, shellEnvGeneration: 2 })).not.toBe(k0);
    expect(
      hostBridgePoolKey({ ...base, confinementKey: "contained" }),
    ).not.toBe(k0);
    expect(
      hostBridgePoolKey({ ...base, resolvedEnvPassthrough: { FOO: "1" } }),
    ).not.toBe(k0);
    expect(
      hostBridgePoolKey({
        ...base,
        skillRoots: [{ id: "s1", path: "/tmp/s1", skills: [] }],
      }),
    ).not.toBe(k0);
  });
});

describe("HostProviderBridgePool", () => {
  it("shares one bridge process across two managers and preserves surviving owner on shutdown", async () => {
    const root = makeScratch("omnyo-host-pool-");
    const artifact = join(root, "fake-bridge.mjs");
    const workerEntry = join(root, "omnyo-provider-bridge-worker.mjs");
    const pidLog = join(root, "pids.txt");

    writeFileSync(
      workerEntry,
      [
        'import { appendFileSync } from "node:fs";',
        'import readline from "node:readline";',
        `appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");`,
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: { sessionRestore: true, threadArchive: false, threadRename: false, threadGoalClear: false, fork: 'none', approvalEnforcedBy: 'runtime', grammarVersions: [3, 3], steerMode: 'queue', skills: { configure: true, reconfigure: true } } } }) + '\\n');",
        "  } else if (msg.method === 'skills/configure') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(artifact, "", "utf8");

    const pool = new HostProviderBridgePool({
      workspacePath: join(root, "neutral-workspace"),
    });

    const bridgeLaunch = makeBridgeLaunch(
      "provider-claude-code",
      artifact,
      join(root, "data"),
    );

    const processKey = providerProcessKey({
      bridgeLaunchKey: bridgeLaunchProcessKey(bridgeLaunch),
      providerId: "claude-code",
      skillRoots: [],
    });

    const makeManager = (workspacePath: string) =>
      new RuntimeProviderProcessManager({
        additionalWorkspaceWriteRoots: [],
        bridgeBundleDir: root,
        captureThreadExitState: (threadId) => ({
          activeTurnId: null,
          pendingTurnStart: false,
          providerThreadId: null,
          threadId,
        }),
        containProviderProcess: undefined,
        createProviderIdentityState: (providerId) => ({
          providerId,
          threadIds: new Set(),
        }),
        env: undefined,
        getNextRequestId: pool.getNextRequestId,
        handleStdoutLine: vi.fn(),
        hostBridgePool: pool,
        onProcessExit: vi.fn(),
        onProviderThreadDetached: vi.fn(),
        onStderr: vi.fn(),
        shellEnvGeneration: 1,
        skillRoots: [],
        workspacePath,
      });

    const mgrA = makeManager(join(root, "env-a"));
    const mgrB = makeManager(join(root, "env-b"));

    await mgrA.ensureProvider({
      bridgeLaunch,
      processKey,
      providerId: "claude-code",
    });
    await mgrB.ensureProvider({
      bridgeLaunch,
      processKey,
      providerId: "claude-code",
    });

    const procA = mgrA.requireProviderProcess({
      processKey,
      providerId: "claude-code",
    });

    const procB = mgrB.requireProviderProcess({
      processKey,
      providerId: "claude-code",
    });

    expect(procA).toBe(procB);
    expect(procA.child.pid).toBeDefined();

    const reconfig = await mgrA.reconfigureSkillRoots([
      { id: "skills-b", path: join(root, "skills-b"), skills: [] },
    ]);

    expect(reconfig.unappliedProcessCount).toBe(1);

    await mgrA.shutdown();
    expect(mgrB.listRunningProviders()).toEqual(["claude-code"]);
    expect(procB.child.exitCode).toBeNull();

    const nextSkillRoots = [
      { id: "skills-b", path: join(root, "skills-b"), skills: [] },
    ];

    const singleReconfig = await mgrB.reconfigureSkillRoots(nextSkillRoots);
    expect(singleReconfig.unappliedProcessCount).toBe(0);
    expect(singleReconfig.rekeyedProcesses).toHaveLength(1);

    const mgrC = makeManager(join(root, "env-c"));

    const nextProcessKey = providerProcessKey({
      bridgeLaunchKey: bridgeLaunchProcessKey(bridgeLaunch),
      providerId: "claude-code",
      skillRoots: nextSkillRoots,
    });

    await mgrC.ensureProvider({
      bridgeLaunch,
      processKey: nextProcessKey,
      providerId: "claude-code",
      skillRoots: nextSkillRoots,
    });
    expect(
      mgrC.requireProviderProcess({
        processKey: nextProcessKey,
        providerId: "claude-code",
      }),
    ).toBe(procB);

    await mgrB.shutdown();
    expect(procB.child.exitCode).toBeNull();
    await mgrC.shutdown();
    await pool.shutdown();
    expect(
      procB.child.exitCode !== null || procB.child.signalCode !== null,
    ).toBe(true);
  });

  it("routes multi-owner notifications, providerThreadId requests, and cancellations accurately", async () => {
    const root = makeScratch("omnyo-host-pool-routing-");
    const artifact = join(root, "fake-bridge.mjs");
    const workerEntry = join(root, "omnyo-provider-bridge-worker.mjs");

    writeFileSync(
      workerEntry,
      [
        'import readline from "node:readline";',
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: { sessionRestore: true, threadArchive: false, threadRename: false, threadGoalClear: false, fork: 'none', approvalEnforcedBy: 'runtime', grammarVersions: [3, 3], steerMode: 'queue', skills: { configure: true, reconfigure: true } } } }) + '\\n');",
        "  } else if (msg.method === 'skills/configure') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        "  } else if (msg.method === 'test/emit-multi') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'thread/identity', params: { threadId: 'thr-a', providerThreadId: 'prov-a' } }) + '\\n');",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'thread/delta', params: { threadId: 'thr-b', deltas: [] } }) + '\\n');",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'tool/call', params: { providerThreadId: 'prov-b', turnId: 't-1', callId: 'c-1', tool: 'echo', arguments: {} } }) + '\\n');",
        `    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: ${JSON.stringify(PROVIDER_TOOL_CALL_CANCELLED_METHOD)}, params: { requestId: 'req-1' } }) + '\\n');`,
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(artifact, "", "utf8");

    const poolStderr: string[] = [];

    const pool = new HostProviderBridgePool({
      onStderr: (line) => {
        poolStderr.push(line);
      },
      workspacePath: join(root, "neutral-workspace"),
    });

    const bridgeLaunch = makeBridgeLaunch(
      "provider-codex",
      artifact,
      join(root, "data"),
    );

    const processKey = providerProcessKey({
      bridgeLaunchKey: bridgeLaunchProcessKey(bridgeLaunch),
      providerId: "codex",
      skillRoots: [],
    });

    const receivedA: Array<Record<string, unknown>> = [];
    const receivedB: Array<Record<string, unknown>> = [];

    const makeManager = (
      workspacePath: string,
      ownProviderToThread: Record<string, string>,
      received: Array<Record<string, unknown>>,
    ) =>
      new RuntimeProviderProcessManager({
        additionalWorkspaceWriteRoots: [],
        bridgeBundleDir: root,
        captureThreadExitState: (threadId) => ({
          activeTurnId: null,
          pendingTurnStart: false,
          providerThreadId: null,
          threadId,
        }),
        containProviderProcess: undefined,
        createProviderIdentityState: (providerId) => ({
          providerId,
          threadIds: new Set(),
        }),
        env: undefined,
        getNextRequestId: pool.getNextRequestId,
        handleStdoutLine: ({ line }) => {
          received.push(JSON.parse(line) as Record<string, unknown>);
        },
        hostBridgePool: pool,
        onProcessExit: vi.fn(),
        onProviderThreadDetached: vi.fn(),
        onStderr: vi.fn(),
        resolveAppThreadIdForProviderThread: ({ providerThreadId }) =>
          providerThreadId !== undefined
            ? ownProviderToThread[providerThreadId]
            : undefined,
        shellEnvGeneration: 1,
        skillRoots: [],
        workspacePath,
      });

    const mgrA = makeManager(
      join(root, "env-a"),
      { "prov-a": "thr-a" },
      receivedA,
    );

    const mgrB = makeManager(
      join(root, "env-b"),
      { "prov-b": "thr-b" },
      receivedB,
    );

    try {
      await mgrA.ensureProvider({
        bridgeLaunch,
        processKey,
        providerId: "codex",
      });
      await mgrB.ensureProvider({
        bridgeLaunch,
        processKey,
        providerId: "codex",
      });

      const procA = mgrA.requireProviderProcess({
        processKey,
        providerId: "codex",
      });

      const procB = mgrB.requireProviderProcess({
        processKey,
        providerId: "codex",
      });

      expect(procA).toBe(procB);
      procA.identity.threadIds.add("thr-a");
      procA.identity.threadIds.add("thr-b");
      mgrA.registerThreadOwner(procA, "thr-a");
      mgrB.registerThreadOwner(procB, "thr-b");

      await sendJsonRpcRequest({
        child: procA.child,
        message: { jsonrpc: "2.0", method: "test/emit-multi", params: {} },
        pending: procA.pending,
        getNextId: pool.getNextRequestId,
        resultSchema: ignoredJsonRpcResultSchema,
      });

      expect(receivedA).toEqual([
        {
          jsonrpc: "2.0",
          method: "thread/identity",
          params: { threadId: "thr-a", providerThreadId: "prov-a" },
        },
        {
          jsonrpc: "2.0",
          method: PROVIDER_TOOL_CALL_CANCELLED_METHOD,
          params: { requestId: "req-1" },
        },
      ]);
      expect(receivedB).toEqual([
        {
          jsonrpc: "2.0",
          method: "thread/delta",
          params: { threadId: "thr-b", deltas: [] },
        },
        {
          jsonrpc: "2.0",
          id: 77,
          method: "tool/call",
          params: {
            providerThreadId: "prov-b",
            turnId: "t-1",
            callId: "c-1",
            tool: "echo",
            arguments: {},
          },
        },
        {
          jsonrpc: "2.0",
          method: PROVIDER_TOOL_CALL_CANCELLED_METHOD,
          params: { requestId: "req-1" },
        },
      ]);
      expect(poolStderr).toEqual([]);
    } finally {
      await mgrA.shutdown();
      await mgrB.shutdown();
      await pool.shutdown();
    }
  });

  it("drops stale explicit threadId notifications and replies with an error for unroutable requests", async () => {
    const root = makeScratch("omnyo-host-pool-unroutable-");
    const artifact = join(root, "fake-bridge.mjs");
    const workerEntry = join(root, "omnyo-provider-bridge-worker.mjs");
    const responseLog = join(root, "responses.jsonl");

    writeFileSync(
      workerEntry,
      [
        'import { appendFileSync } from "node:fs";',
        'import readline from "node:readline";',
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.method === 'initialize') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 2, capabilities: { sessionRestore: true, threadArchive: false, threadRename: false, threadGoalClear: false, fork: 'none', approvalEnforcedBy: 'runtime', grammarVersions: [3, 3], steerMode: 'queue', skills: { configure: true, reconfigure: true } } } }) + '\\n');",
        "  } else if (msg.method === 'skills/configure') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        "  } else if (msg.method === 'test/emit-unroutable') {",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'thread/delta', params: { threadId: 'thr-stale', deltas: [] } }) + '\\n');",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tool/call', params: { threadId: 'thr-stale', providerThreadId: 'prov-stale' } }) + '\\n');",
        "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');",
        "  } else if (!msg.method && msg.id !== undefined) {",
        `    appendFileSync(${JSON.stringify(responseLog)}, JSON.stringify(msg) + "\\n");`,
        "  }",
        "});",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(artifact, "", "utf8");

    const poolStderr: string[] = [];

    const pool = new HostProviderBridgePool({
      onStderr: (line) => {
        poolStderr.push(line);
      },
      workspacePath: join(root, "neutral-workspace"),
    });

    const bridgeLaunch = makeBridgeLaunch(
      "provider-codex",
      artifact,
      join(root, "data"),
    );

    const processKey = providerProcessKey({
      bridgeLaunchKey: bridgeLaunchProcessKey(bridgeLaunch),
      providerId: "codex",
      skillRoots: [],
    });

    const receivedA: Array<Record<string, unknown>> = [];

    const mgrA = new RuntimeProviderProcessManager({
      additionalWorkspaceWriteRoots: [],
      bridgeBundleDir: root,
      captureThreadExitState: (threadId) => ({
        activeTurnId: null,
        pendingTurnStart: false,
        providerThreadId: null,
        threadId,
      }),
      containProviderProcess: undefined,
      createProviderIdentityState: (providerId) => ({
        providerId,
        threadIds: new Set(),
      }),
      env: undefined,
      getNextRequestId: pool.getNextRequestId,
      handleStdoutLine: ({ line }) => {
        receivedA.push(JSON.parse(line) as Record<string, unknown>);
      },
      hostBridgePool: pool,
      onProcessExit: vi.fn(),
      onProviderThreadDetached: vi.fn(),
      onStderr: vi.fn(),
      resolveAppThreadIdForProviderThread: ({ providerThreadId }) =>
        providerThreadId === "prov-a" ? "thr-a" : undefined,
      shellEnvGeneration: 1,
      skillRoots: [],
      workspacePath: join(root, "env-a"),
    });

    try {
      await mgrA.ensureProvider({
        bridgeLaunch,
        processKey,
        providerId: "codex",
      });

      const procA = mgrA.requireProviderProcess({
        processKey,
        providerId: "codex",
      });

      procA.identity.threadIds.add("thr-a");
      mgrA.registerThreadOwner(procA, "thr-a");

      await sendJsonRpcRequest({
        child: procA.child,
        message: { jsonrpc: "2.0", method: "test/emit-unroutable", params: {} },
        pending: procA.pending,
        getNextId: pool.getNextRequestId,
        resultSchema: ignoredJsonRpcResultSchema,
      });

      expect(receivedA).toEqual([]);
      expect(poolStderr).toEqual([
        'Dropping unroutable provider notification "thread/delta" on shared "codex" bridge.',
        'No owner matched inbound provider request "tool/call" on shared "codex" bridge.',
      ]);

      await vi.waitFor(() => {
        expect(existsSync(responseLog)).toBe(true);

        const lines = readFileSync(responseLog, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean);

        expect(lines.length).toBeGreaterThanOrEqual(1);
      });

      const responses = readFileSync(responseLog, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              id?: number;
              error?: { message?: string };
            },
        );

      expect(responses).toContainEqual(
        expect.objectContaining({
          id: 99,
          error: expect.objectContaining({
            message: expect.stringContaining("tool/call"),
          }),
        }),
      );
    } finally {
      await mgrA.shutdown();
      await pool.shutdown();
    }
  });
});
