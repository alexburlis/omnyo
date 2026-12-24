import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
});
