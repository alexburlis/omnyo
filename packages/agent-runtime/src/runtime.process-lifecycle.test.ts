import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentRuntime } from "./runtime.js";
import {
  createProviderForId,
  type BridgeProtocolAdapter,
} from "./bridge-protocol-adapter.js";
import { RuntimeProviderProcessManager } from "./runtime-provider-process.js";
import { RuntimeThreadIdentityRegistry } from "./runtime-thread-identity.js";
import {
  parseJsonRpcLine,
  settleJsonRpcResponse,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import {
  createRuntimeHarnessContext,
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  resumeDefaultThread,
  runPromptTurn,
  scriptedEchoProcessEnv,
  startDefaultThread,
  wait,
  waitForRuntimeState,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  withBridgeLaunch,
  type ScriptedEchoLaunchScript,
} from "./test/runtime-test-harness.js";
import type {
  AgentRuntime,
  AgentRuntimeBridgeLaunch,
  AgentRuntimeOptions,
} from "./types.js";

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

const stoppedProcessPids = (log: string[]): number[] =>
  log
    .filter((l) => l.startsWith("spawn:"))
    .map((l) => Number(l.slice("spawn:".length)))
    .filter((pid) => !processIsAlive(pid));

const readLogLines = (logPath: string): string[] => {
  if (!existsSync(logPath)) return [];

  const content = readFileSync(logPath, "utf8").trim();

  return content.length > 0 ? content.split("\n") : [];
};

const CODEX_SCRIPT: ScriptedEchoLaunchScript = {
  identifyProcess: true,
  sessionRestorable: true,
};

const MANAGER_BRIDGE_LAUNCH = createScriptedEchoLaunch();

const SUPERSEDING_BRIDGE_LAUNCH = {
  ...MANAGER_BRIDGE_LAUNCH,
  source: {
    ...MANAGER_BRIDGE_LAUNCH.source,
    digest: `b${MANAGER_BRIDGE_LAUNCH.source.digest.slice(1)}`,
  },
};

const MANAGER_PROVIDER = {
  bridgeLaunch: MANAGER_BRIDGE_LAUNCH,
  processKey: "fake",
  providerId: "fake",
};

describe("createAgentRuntime process lifecycle", () => {
  let tmpDir: string;
  let fixturePidFile: string | undefined;
  const runtimes: AgentRuntime[] = [];
  const managers: RuntimeProviderProcessManager[] = [];

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omnyo-runtime-test-"));
  });

  afterEach(async () => {
    await Promise.all([
      ...runtimes.splice(0).map((r) => r.shutdown()),
      ...managers.splice(0).map((m) => m.shutdown()),
    ]);

    if (fixturePidFile && existsSync(fixturePidFile)) {
      const pid = Number(readFileSync(fixturePidFile, "utf8"));

      if (processIsAlive(pid)) process.kill(pid, "SIGKILL");
      await waitForRuntimeState({
        label: "fixture writer exit",
        predicate: () => !processIsAlive(pid),
        timeoutMs: 5_000,
      });
    }

    fixturePidFile = undefined;
    vi.unstubAllEnvs();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  function createManagerAdapter(args: {
    adapterProcessEnv?: Record<string, string>;
    rawScriptPath?: string;
  }): BridgeProtocolAdapter {
    const adapter = createProviderForId("fake", {
      additionalWorkspaceWriteRoots: [],
      bridgeLaunch: createScriptedEchoLaunch(),
    });

    const proc =
      args.rawScriptPath === undefined
        ? adapter.process
        : { command: adapter.process.command, args: [args.rawScriptPath] };

    return {
      ...adapter,
      process: {
        ...proc,
        ...(args.adapterProcessEnv !== undefined
          ? { env: args.adapterProcessEnv }
          : {}),
      },
    };
  }

  function createManager(args: {
    adapterProcessEnv?: Record<string, string>;
    containProviderProcess?: AgentRuntimeOptions["containProviderProcess"];
    createAdapter?: () => BridgeProtocolAdapter;
    env?: Record<string, string>;
    handleStdoutLine?: (line: string, childPid: number | undefined) => void;
    onStderr?: NonNullable<AgentRuntimeOptions["onStderr"]>;
    onProcessExit?: NonNullable<AgentRuntimeOptions["onProcessExit"]>;
    rawScriptPath?: string;
  }): RuntimeProviderProcessManager {
    const identityRegistry = new RuntimeThreadIdentityRegistry();
    let nextRequestId = 1;
    const adapter = createManagerAdapter(args);

    const manager = new RuntimeProviderProcessManager({
      additionalWorkspaceWriteRoots: [],
      createAdapter: args.createAdapter ?? (() => adapter),
      bridgeBundleDir: undefined,
      bridgeNodeExecutablePath: process.execPath,
      captureThreadExitState: (threadId) => ({
        activeTurnId: null,
        pendingTurnStart: false,
        providerThreadId:
          identityRegistry.getProviderThreadId(threadId) ?? null,
        threadId,
      }),
      containProviderProcess: args.containProviderProcess,
      createProviderIdentityState: (providerId) =>
        identityRegistry.createProviderState({ providerId }),
      env: args.env,
      getNextRequestId: () => nextRequestId++,
      handleStdoutLine: ({ line, providerProcess }) => {
        args.handleStdoutLine?.(line, providerProcess.child.pid);
        const parsed = parseJsonRpcLine(line);

        if (parsed.kind === "response") {
          settleJsonRpcResponse({
            id: parsed.parsedId,
            pending: providerProcess.pending,
            response: parsed.parsed,
          });
        }
      },
      onProcessExit: args.onProcessExit ?? vi.fn(),
      onProviderThreadDetached: ({ threadId }) =>
        identityRegistry.clearThread(threadId),
      onStderr: args.onStderr,
      skillRoots: [],
      workspacePath: tmpDir,
    });

    managers.push(manager);

    return manager;
  }

  const ensureCrashing = (manager: RuntimeProviderProcessManager) =>
    expect(manager.ensureProvider(MANAGER_PROVIDER)).rejects.toThrow(
      /exited during startup|exited/i,
    );

  function writeCrashOnceScript(
    scriptPath: string,
    startMarker: string,
    startsLog: string,
    firstStartBody: string,
  ): void {
    writeFileSync(
      scriptPath,
      `const { existsSync, writeFileSync, appendFileSync } = require("node:fs");
      const { spawn } = require("node:child_process");
      const startMarker = ${JSON.stringify(startMarker)};
      appendFileSync(${JSON.stringify(startsLog)}, process.pid + "\\n");
      if (!existsSync(startMarker)) {
        writeFileSync(startMarker, "started");
        ${firstStartBody}
      } else {
        const rl = require("node:readline").createInterface({ input: process.stdin });
        rl.on("line", (line) => {
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            process.stdout.write(JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { protocolVersion: 2, capabilities: { grammarVersions: [3, 3] } },
            }) + "\\n");
          }
        });
        setInterval(() => {}, 1_000);
      }`,
    );
  }

  const setup = (
    runtime?: Omit<Partial<AgentRuntimeOptions>, "workspacePath">,
    launch?: Parameters<typeof createRuntimeHarnessContext>[0]["launch"],
  ) =>
    createRuntimeHarnessContext({
      workspacePath: tmpDir,
      runtimes,
      runtime,
      launch,
    });

  const setupCodex = (scripted?: ScriptedEchoLaunchScript) =>
    setup(undefined, {
      pluginId: "provider-codex",
      scripted: { ...CODEX_SCRIPT, ...scripted },
    });

  it("handles JSON-RPC error responses from provider", async () => {
    const { runtime } = setup(undefined, {
      scripted: { unsupportedMethods: ["turn/start"] },
    });

    await startDefaultThread(runtime);
    await expect(runPromptTurn(runtime, "hi")).rejects.toThrow(
      "Method not found",
    );
  });

  it("fires onProcessExit when provider crashes", async () => {
    const exitInfo = vi.fn();

    const { runtime } = setup({
      env: scriptedEchoProcessEnv({ exitAfter: "initialize" }),
      onProcessExit: exitInfo,
    });

    await runtime.ensureProvider({ providerId: "fake" });
    await waitForRuntimeState({
      label: "provider process exit callback",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    expect(exitInfo).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: "fake", code: 0, expected: false }),
    );
  });

  it.each([
    ["codex", "", ["--max-semi-space-size=4"]],
    ["fake", "", []],
    ["codex", "--max-semi-space-size=8", []],
    ["codex", "--max-old-space-size=512", []],
  ] as const)(
    "respects the %s bridge's Node heap settings (%s)",
    async (providerId, options, expected) => {
      const manager = createManager({
        adapterProcessEnv: { NODE_OPTIONS: options },
      });

      const key = { processKey: providerId, providerId };

      await manager.ensureProvider({
        ...key,
        bridgeLaunch: MANAGER_BRIDGE_LAUNCH,
      });

      const { spawnargs } = manager.requireProviderProcess(key).child;
      expect(
        spawnargs.filter((arg) => arg.startsWith("--max-semi-space-size")),
      ).toEqual(expected);
    },
  );

  it("retires a threadless bridge process superseded by a new artifact hash", async () => {
    const manager = createManager({});
    const staleKey = "fake#bridge:aaaaaaaaaaaaaaaa";
    const freshKey = "fake#bridge:bbbbbbbbbbbbbbbb";

    await manager.ensureProvider({
      bridgeLaunch: MANAGER_BRIDGE_LAUNCH,
      processKey: staleKey,
      providerId: "fake",
    });

    const staleProcess = manager.requireProviderProcess({
      processKey: staleKey,
      providerId: "fake",
    });

    await manager.ensureProvider({
      bridgeLaunch: SUPERSEDING_BRIDGE_LAUNCH,
      processKey: freshKey,
      providerId: "fake",
    });
    expect(processIsAlive(staleProcess.child.pid ?? 0)).toBe(false);
    expect(() =>
      manager.requireProviderProcess({
        processKey: staleKey,
        providerId: "fake",
      }),
    ).toThrow();
    expect(
      manager.requireProviderProcess({
        processKey: freshKey,
        providerId: "fake",
      }).child.killed,
    ).toBe(false);
  });

  it("keeps an old-hash bridge process that still owns a thread", async () => {
    const manager = createManager({});
    const staleKey = "fake#bridge:aaaaaaaaaaaaaaaa";

    await manager.ensureProvider({
      bridgeLaunch: MANAGER_BRIDGE_LAUNCH,
      processKey: staleKey,
      providerId: "fake",
    });

    const staleProcess = manager.requireProviderProcess({
      processKey: staleKey,
      providerId: "fake",
    });

    staleProcess.identity.threadIds.add("thread-live");
    await manager.ensureProvider({
      bridgeLaunch: MANAGER_BRIDGE_LAUNCH,
      processKey: "fake#bridge:bbbbbbbbbbbbbbbb",
      providerId: "fake",
    });
    expect(staleProcess.child.killed).toBe(false);
    expect(
      manager.requireProviderProcess({
        processKey: staleKey,
        providerId: "fake",
      }),
    ).toBe(staleProcess);
  });

  it("contains the provider process before startup completes", async () => {
    let releaseContainment: () => void = () => undefined;
    const containedPids: number[] = [];

    const manager = createManager({
      containProviderProcess: (pid) => {
        containedPids.push(pid);

        return new Promise<void>((resolve) => {
          releaseContainment = resolve;
        });
      },
    });

    let started = false;

    const starting = manager.ensureProvider(MANAGER_PROVIDER).then(() => {
      started = true;
    });

    await waitForRuntimeState({
      label: "containment request",
      predicate: () => containedPids.length === 1,
      timeoutMs: 5_000,
    });
    await wait(50);
    expect(started).toBe(false);
    releaseContainment();
    await starting;
    expect(containedPids).toEqual([
      manager.requireProviderProcess(MANAGER_PROVIDER).child.pid,
    ]);
  });

  it("fails startup and stops the provider when containment fails", async () => {
    let containedPid: number | undefined;

    const manager = createManager({
      containProviderProcess: async (pid) => {
        containedPid = pid;
        throw new Error("host job unavailable");
      },
    });

    await expect(manager.ensureProvider(MANAGER_PROVIDER)).rejects.toThrow(
      "host job unavailable",
    );
    expect(containedPid).toBeTypeOf("number");
    await waitForRuntimeState({
      label: "uncontained provider exit",
      predicate: () => !processIsAlive(containedPid ?? 0),
      timeoutMs: 5_000,
    });
  });

  it("waits for provider retirement before starting a same-key replacement", async () => {
    const manager = createManager({});

    await manager.ensureProvider(MANAGER_PROVIDER);
    const retiringProcess = manager.requireProviderProcess(MANAGER_PROVIDER);

    await Promise.all([
      manager.shutdownProvider(MANAGER_PROVIDER),
      manager.ensureProvider(MANAGER_PROVIDER),
    ]);
    expect(manager.requireProviderProcess(MANAGER_PROVIDER)).not.toBe(
      retiringProcess,
    );
  });

  it("does not wait for stalled replacement initialization during full shutdown", async () => {
    const stalledBridge = join(tmpDir, "stalled-provider.cjs");
    const stalledBridgeStarted = join(tmpDir, "stalled-provider-started");

    writeFileSync(
      stalledBridge,
      `require("readline").createInterface({input:process.stdin}).once("line",line=>{require("fs").writeFileSync(${JSON.stringify(stalledBridgeStarted)},"");setTimeout(()=>console.log(JSON.stringify({jsonrpc:"2.0",id:JSON.parse(line).id,result:{protocolVersion:2,capabilities:{grammarVersions:[3,3]}}})),3000)});`,
    );
    let starts = 0;

    const manager = createManager({
      createAdapter: () =>
        createManagerAdapter(
          starts++ === 0 ? {} : { rawScriptPath: stalledBridge },
        ),
    });

    await manager.ensureProvider(MANAGER_PROVIDER);
    const retirement = manager.shutdownProvider(MANAGER_PROVIDER);
    const replacementStart = manager.ensureProvider(MANAGER_PROVIDER);

    await waitForRuntimeState({
      label: "the replacement bridge to begin initialization",
      predicate: () => existsSync(stalledBridgeStarted),
      timeoutMs: 1_000,
    });
    expect(starts).toBe(2);
    const replacementProcess = manager.requireProviderProcess(MANAGER_PROVIDER);
    const fullShutdown = manager.shutdown();

    const operations = Promise.all([
      retirement,
      replacementStart,
      fullShutdown,
    ]);

    let completionTimer: ReturnType<typeof setTimeout> | undefined;

    const completedPromptly = await Promise.race([
      operations.then(() => true),
      new Promise<false>((resolve) => {
        completionTimer = setTimeout(() => resolve(false), 1_000);
        completionTimer.unref();
      }),
    ]);

    if (completionTimer !== undefined) clearTimeout(completionTimer);
    await expect(operations).resolves.toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(completedPromptly).toBe(true);
    expect(processIsAlive(replacementProcess.child.pid ?? 0)).toBe(false);
    await manager.ensureProvider(MANAGER_PROVIDER);
    expect(manager.listRunningProviders()).toEqual([]);
  });

  it("bounds provider stderr while data arrives without a newline", async () => {
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();
    const stderrLines: string[] = [];
    const crashScript = join(tmpDir, "large-stderr-provider.cjs");

    writeFileSync(
      crashScript,
      `process.exitCode = 42;\nprocess.stderr.write("a".repeat(100_000) + "stderr-tail");`,
    );

    const manager = createManager({
      onProcessExit: exitInfo,
      onStderr: (line) => stderrLines.push(line),
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "bounded provider stderr exit callback",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    const stderr = exitInfo.mock.calls[0]?.[0].stderr;
    expect(Buffer.byteLength(stderr ?? "", "utf8")).toBeLessThanOrEqual(4_000);
    expect(stderr?.endsWith("stderr-tail")).toBe(true);
    const providerStderr = stderrLines.filter((l) => l.endsWith("stderr-tail"));
    expect(providerStderr).toHaveLength(1);
    expect(
      Buffer.byteLength(providerStderr[0] ?? "", "utf8"),
    ).toBeLessThanOrEqual(4_000);
  });

  it("drains provider stderr before reporting process exit", async () => {
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();
    const crashScript = join(tmpDir, "delayed-stderr-provider.cjs");

    const delayedWriter =
      'setTimeout(() => process.stderr.write("stderr-after-exit"), 50);';

    writeFileSync(
      crashScript,
      `const { spawn } = require("node:child_process");
      const writer = spawn(process.execPath, ["-e", ${JSON.stringify(delayedWriter)}], {
        detached: process.platform === "win32",
        stdio: ["ignore", "ignore", "inherit"],
      });
      writer.unref();
      process.exit(42);`,
    );

    const manager = createManager({
      onProcessExit: exitInfo,
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "drained provider stderr exit callback",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    expect(exitInfo.mock.calls[0]?.[0].stderr).toBe("stderr-after-exit");
  });

  it("does not wait for an already-exited provider during shutdown", async () => {
    const crashScript = join(tmpDir, "open-stderr-provider.cjs");

    writeFileSync(
      crashScript,
      `const { spawn } = require("node:child_process");
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 400);"], {
        stdio: ["ignore", "ignore", "inherit"],
      }).unref();
      setTimeout(() => process.exit(42), 100);`,
    );
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

    const manager = createManager({
      onProcessExit: exitInfo,
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "exited provider reported",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    const startedAt = Date.now();

    await manager.shutdown();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("waits for an exited provider to finalize before replacing it", async () => {
    const crashScript = join(tmpDir, "replace-after-stderr-provider.cjs");
    const startMarker = join(tmpDir, "replace-after-stderr.started");
    const startsLog = join(tmpDir, "replace-after-stderr.starts");

    writeCrashOnceScript(
      crashScript,
      startMarker,
      startsLog,
      `spawn(process.execPath, ["-e", "setTimeout(() => {}, 400);"], {
        stdio: ["ignore", "ignore", "inherit"],
      }).unref();
      setTimeout(() => process.exit(42), 100);`,
    );
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

    const manager = createManager({
      onProcessExit: exitInfo,
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "exited provider reported",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    const [exitedPid] = readLogLines(startsLog).map(Number);

    await manager.ensureProvider(MANAGER_PROVIDER);

    const replacementProvider =
      manager.requireProviderProcess(MANAGER_PROVIDER);

    expect(exitedPid).toBeDefined();
    expect(replacementProvider.child.exitCode).toBeNull();
    expect(replacementProvider.child.killed).toBe(false);
    expect(readLogLines(startsLog).map(Number)).toHaveLength(2);
    expect(manager.listRunningProviders()).toEqual(["fake"]);
  });

  it("starts a single replacement for concurrent callers after an exit", async () => {
    const crashScript = join(tmpDir, "concurrent-replace-provider.cjs");
    const startsLog = join(tmpDir, "concurrent-replace.starts");
    const startMarker = join(tmpDir, "concurrent-replace.started");

    writeCrashOnceScript(
      crashScript,
      startMarker,
      startsLog,
      `spawn(process.execPath, ["-e", "setTimeout(() => {}, 400);"], {
        stdio: ["ignore", "ignore", "inherit"],
      }).unref();
      setTimeout(() => process.exit(42), 100);`,
    );
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

    const manager = createManager({
      onProcessExit: exitInfo,
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "exited provider reported",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    const [exitedPid] = readLogLines(startsLog).map(Number);

    await Promise.all([
      manager.ensureProvider(MANAGER_PROVIDER),
      manager.ensureProvider(MANAGER_PROVIDER),
      manager.ensureProvider(MANAGER_PROVIDER),
    ]);
    await wait(150);

    const replacementProvider =
      manager.requireProviderProcess(MANAGER_PROVIDER);

    expect(exitedPid).toBeDefined();
    expect(replacementProvider.child.exitCode).toBeNull();
    expect(replacementProvider.child.killed).toBe(false);
    expect(readLogLines(startsLog).map(Number)).toHaveLength(2);
    expect(manager.listRunningProviders()).toEqual(["fake"]);
    expect(manager.listRunningProviders()).toEqual(["fake"]);
  });

  it("cuts off inherited provider output before starting a replacement", async () => {
    const crashScript = join(tmpDir, "stale-descendant-output-provider.cjs");
    const startMarker = join(tmpDir, "stale-descendant-output.started");
    const startsLog = join(tmpDir, "stale-descendant-output.starts");
    const childPidFile = join(tmpDir, "writer.pid");

    fixturePidFile = childPidFile;
    const writeMarker = join(tmpDir, "stale-descendant-output.wrote");

    const delayedWriter = `const fs = require("node:fs");
      const writeMarker = ${JSON.stringify(writeMarker)};
      process.on("SIGTERM", () => {});
      setTimeout(() => {
        fs.writeFileSync(writeMarker, "wrote");
        process.stdout.write("stale-from-old-provider\\n");
      }, 1_200);
      setTimeout(() => process.exit(0), 5_000);`;

    writeCrashOnceScript(
      crashScript,
      startMarker,
      startsLog,
      `const writer = spawn(process.execPath, ["-e", ${JSON.stringify(delayedWriter)}], {
        detached: process.platform === "win32",
        stdio: ["ignore", "inherit", "inherit"],
      });
      writeFileSync(${JSON.stringify(childPidFile)}, String(writer.pid));
      writer.unref();
      setTimeout(() => process.exit(42), 50);`,
    );
    const lines: Array<{ childPid: number | undefined; line: string }> = [];
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

    const manager = createManager({
      handleStdoutLine: (line, childPid) => lines.push({ childPid, line }),
      onProcessExit: exitInfo,
      rawScriptPath: crashScript,
    });

    await ensureCrashing(manager);
    await waitForRuntimeState({
      label: "exited provider reported",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    const [exitedPid] = readLogLines(startsLog).map(Number);

    await manager.ensureProvider(MANAGER_PROVIDER);
    await waitForRuntimeState({
      label: "old provider descendant attempted delayed output",
      timeoutMs: 5_000,
      predicate: () => existsSync(writeMarker),
    });
    await wait(100);

    const replacementProvider =
      manager.requireProviderProcess(MANAGER_PROVIDER);

    expect(exitedPid).toBeDefined();
    expect(replacementProvider.child.exitCode).toBeNull();
    expect(replacementProvider.child.killed).toBe(false);
    expect(readLogLines(startsLog).map(Number)).toHaveLength(2);
    expect(manager.listRunningProviders()).toEqual(["fake"]);
    expect(lines).not.toContainEqual({
      childPid: exitedPid,
      line: "stale-from-old-provider",
    });
  });

  it("treats shutdown process errors as expected without carrying state to replacement processes", async () => {
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();
    const manager = createManager({ onProcessExit: exitInfo });

    await manager.ensureProvider(MANAGER_PROVIDER);

    const shuttingDownProcess =
      manager.requireProviderProcess(MANAGER_PROVIDER);

    const shutdown = manager.shutdownProvider({
      processKey: "fake",
      providerId: "fake",
      timeoutMs: 50,
    });

    shuttingDownProcess.child.emit(
      "error",
      new Error("simulated shutdown process error"),
    );
    expect(exitInfo).toHaveBeenCalledTimes(1);
    expect(exitInfo).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        code: null,
        expected: true,
        providerId: "fake",
      }),
    );
    await shutdown;

    await manager.ensureProvider(MANAGER_PROVIDER);
    const replacementProcess = manager.requireProviderProcess(MANAGER_PROVIDER);

    replacementProcess.child.emit("exit", 64, null);
    replacementProcess.child.emit("close", 64, null);
    await waitForRuntimeState({
      label: "unexpected replacement process exit",
      predicate: () => exitInfo.mock.calls.length === 2,
    });
    expect(exitInfo).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        code: 64,
        expected: false,
        providerId: "fake",
      }),
    );

    const replacementExited = new Promise<void>((resolve) =>
      replacementProcess.child.once("exit", () => resolve()),
    );

    expect(replacementProcess.child.pid).not.toBe(
      shuttingDownProcess.child.pid,
    );
    replacementProcess.child.kill("SIGTERM");
    await replacementExited;
    expect(manager.listRunningProviders()).toEqual([]);
  });

  it("runs every codex thread on one provider process", async () => {
    const { events, processLog, runtime } = setupCodex();

    await startDefaultThread(runtime, { providerId: "codex", threadId: "t1" });
    await startDefaultThread(runtime, { providerId: "codex", threadId: "t2" });
    expect(
      processLog.read().filter((l) => l.startsWith("spawn:")),
    ).toHaveLength(1);
    const firstSession = runtime.getProviderSession("t1");
    const secondSession = runtime.getProviderSession("t2");
    expect(firstSession).toBeTruthy();
    expect(secondSession).toBeTruthy();
    expect(firstSession!.providerThreadId).not.toBe(
      secondSession!.providerThreadId,
    );

    await Promise.all([
      runPromptTurn(runtime, "first", { threadId: "t1" }),
      runPromptTurn(runtime, "second", { threadId: "t2" }),
    ]);
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "first",
      threadId: "t1",
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "second",
      threadId: "t2",
    });

    const pidOf = (threadId: string) =>
      events
        .filter((e) => e.type === "item/completed" && e.threadId === threadId)
        .map((e) =>
          e.type === "item/completed" && e.item.type === "agentMessage"
            ? e.item.text.split(":")[1]
            : undefined,
        )
        .find((pid) => pid !== undefined);

    expect(pidOf("t1")).toBeDefined();
    expect(pidOf("t1")).toBe(pidOf("t2"));

    await runtime.stopThread({ threadId: "t1" });
    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    await runPromptTurn(runtime, "still alive", { threadId: "t2" });
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "still alive",
      threadId: "t2",
    });
    expect(stoppedProcessPids(processLog.read())).toHaveLength(0);
  });

  it("retires the provider process when session construction fails", async () => {
    const { processLog, runtime } = setupCodex({
      failMethods: [
        { method: "thread/start", message: "no rollout found for t1" },
      ],
    });

    await expect(
      startDefaultThread(runtime, { providerId: "codex" }),
    ).rejects.toThrow("no rollout found");
    expect(runtime.getProviderSession("t1")).toBeNull();
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(stoppedProcessPids(processLog.read())).toHaveLength(1);
  });

  it("gives a changed declaration its own bridge process at the same artifact hash", async () => {
    const record = createScriptedEchoRequestRecord();

    const bridgeLaunch: AgentRuntimeBridgeLaunch = createScriptedEchoLaunch({
      pluginId: "provider-declared",
      digest: "d".repeat(64),
    });

    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath: tmpDir,
        env: record.env,
        onEvent: () => {},
        onToolCall: async () => ({ contentItems: [], success: true }),
      }),
      bridgeLaunch,
    );

    runtimes.push(runtime);

    const initializeCount = () =>
      record.read().filter((r) => r.method === "initialize").length;

    await startDefaultThread(runtime, {
      providerId: "declared",
      threadId: "t1",
    });
    await startDefaultThread(runtime, {
      providerId: "declared",
      threadId: "t2",
    });
    expect(initializeCount()).toBe(1);

    await startDefaultThread(runtime, {
      bridgeLaunch: {
        ...bridgeLaunch,
        capabilities: {
          ...bridgeLaunch.capabilities,
          supportsThreadRename: !bridgeLaunch.capabilities.supportsThreadRename,
        },
      },
      providerId: "declared",
      threadId: "t3",
    });
    expect(initializeCount()).toBe(2);
  });

  it("starts threads of two skill catalogs at once without retiring either bridge", async () => {
    const { runtime } = setup();
    const bridgeLaunch = createScriptedEchoLaunch();

    const startWithSkill = (threadId: string, name: string) => {
      const path = join(tmpDir, `skills-${name}`);

      mkdirSync(join(path, name), { recursive: true });
      writeFileSync(join(path, name, "SKILL.md"), `---\nname: ${name}\n---\n`);

      return startDefaultThread(runtime, {
        bridgeLaunch,
        skillRoots: [
          { id: `skills:${name}`, path, skills: [{ name, description: name }] },
        ],
        threadId,
        providerId: "scripted",
      });
    };

    await Promise.all([
      startWithSkill("t1", "first"),
      startWithSkill("t2", "second"),
    ]);
    expect(runtime.hasThread("t1")).toBe(true);
    expect(runtime.hasThread("t2")).toBe(true);
  });

  it("reaps a codex session after a terminal provider error before turn start", async () => {
    const { events, processLog, runtime } = setupCodex();

    await startDefaultThread(runtime, { providerId: "codex" });
    const initialSession = runtime.getProviderSession("t1");
    expect(initialSession).toBeTruthy();

    await runPromptTurn(runtime, "prestart_fail:401_Unauthorized");
    await waitForRuntimeState({
      events,
      label: "pre-start provider error",
      predicate: () =>
        events.some((e) => e.type === "provider/error" && e.threadId === "t1"),
      providerId: "codex",
      runtime,
    });
    expect(runtime.getActiveTurnId("t1")).toBeNull();

    const result = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now() + 60 * 60 * 1000,
    });

    expect(result.reapedSessions).toEqual([
      expect.objectContaining({
        providerId: "codex",
        providerThreadId: initialSession!.providerThreadId,
        threadId: "t1",
      }),
    ]);
    expect(runtime.getProviderSession("t1")).toBeNull();
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(stoppedProcessPids(processLog.read())).toHaveLength(1);
  });

  it("caps only idle restorable sessions for the requested provider", async () => {
    const { runtime, events } = setupCodex();

    await startDefaultThread(runtime, { providerId: "codex" });
    await runPromptTurn(runtime, "before idle limit");
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "before idle limit",
      threadId: "t1",
    });

    const sweep = (provider: string, elapsed: number) =>
      runtime.reapIdleProviderSessions({
        idleForMs: 600_000,
        nowMs: Date.now() + elapsed,
        idleLimitMsByProvider: { [provider]: 120_000 },
      });

    expect((await sweep("codex", 90_000)).retainedSessions[0]?.reason).toBe(
      "idle-grace",
    );
    expect((await sweep("other", 150_000)).retainedSessions[0]?.reason).toBe(
      "idle-grace",
    );
    expect((await sweep("codex", 150_000)).reapedSessions).toMatchObject([
      { threadId: "t1" },
    ]);
  });

  it("reaps an idle codex session and resumes it on a new process", async () => {
    const { events, processLog, runtime } = setupCodex();

    await startDefaultThread(runtime, { providerId: "codex" });
    const initialSession = runtime.getProviderSession("t1");
    expect(initialSession).toBeTruthy();

    await runPromptTurn(runtime, "before reap");
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "before reap",
      threadId: "t1",
    });

    const belowThresholdResult = await runtime.reapIdleProviderSessions({
      idleForMs: 30 * 60 * 1000,
      nowMs: Date.now() + 29 * 60 * 1000,
    });

    expect(belowThresholdResult.reapedSessions).toEqual([]);
    expect(belowThresholdResult.retainedSessions).toEqual([
      expect.objectContaining({
        threadId: "t1",
        reason: "idle-grace",
        processId: expect.any(Number),
      }),
    ]);
    expect(runtime.hasThread("t1")).toBe(true);
    expect(stoppedProcessPids(processLog.read())).toHaveLength(0);

    const result = await runtime.reapIdleProviderSessions({
      idleForMs: 30 * 60 * 1000,
      nowMs: Date.now() + 31 * 60 * 1000,
    });

    const reapedSession = result.reapedSessions[0];
    expect(result.reapedSessions).toHaveLength(1);
    expect(reapedSession).toMatchObject({
      providerId: "codex",
      providerThreadId: initialSession!.providerThreadId,
      threadId: "t1",
    });
    expect(reapedSession!.idleForMs).toBeGreaterThanOrEqual(30 * 60 * 1000);
    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.getProviderSession("t1")).toBeNull();
    expect(runtime.listRunningProviders()).toEqual([]);

    await resumeDefaultThread(runtime, initialSession!.providerThreadId, {
      providerId: "codex",
    });
    await runPromptTurn(runtime, "after reap");
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "after reap",
      threadId: "t1",
    });
    const logLines = processLog.read();
    expect(logLines.filter((l) => l.startsWith("spawn:"))).toHaveLength(2);
    expect(stoppedProcessPids(logLines)).toHaveLength(1);
    expect(
      logLines.some(
        (l) =>
          l.startsWith("thread/resume:") &&
          l.endsWith(`:t1:${initialSession!.providerThreadId}`),
      ),
    ).toBe(true);
  });

  it("does not reap a codex thread process while a turn is active", async () => {
    const { events, processLog, runtime } = setupCodex();

    await startDefaultThread(runtime, { providerId: "codex" });
    await runPromptTurn(runtime, "hold_turn");

    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: "codex",
      runtime,
      threadId: "t1",
    });

    expect(runtime.getActiveTurnId("t1")).toBe(turnId);

    const firstResult = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now() + 60 * 60 * 1000,
    });

    const secondResult = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now() + 60 * 60 * 1000,
    });

    expect(firstResult.reapedSessions).toEqual([]);
    expect(secondResult.reapedSessions).toEqual([]);
    expect(firstResult.retainedSessions).toEqual([
      expect.objectContaining({
        threadId: "t1",
        reason: "active-turn",
        processId: expect.any(Number),
      }),
    ]);
    expect(runtime.hasThread("t1")).toBe(true);
    expect(stoppedProcessPids(processLog.read())).toHaveLength(0);
  });

  it("reaps a restorable non-Codex session", async () => {
    const { processLog, runtime } = setup(undefined, {
      pluginId: "provider-claude-code",
      scripted: { sessionRestorable: true },
    });

    await startDefaultThread(runtime, { providerId: "claude-code" });

    const result = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now(),
    });

    expect(result.reapedSessions).toEqual([
      expect.objectContaining({ providerId: "claude-code", threadId: "t1" }),
    ]);
    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(stoppedProcessPids(processLog.read())).toHaveLength(1);
  });

  it("restarts the idle grace when background work settles after the turn", async () => {
    const idleForMs = 500;

    const { events, runtime } = setup(undefined, {
      pluginId: "provider-claude-code",
      scripted: { sessionRestorable: true },
    });

    await startDefaultThread(runtime, { providerId: "claude-code" });
    await runPromptTurn(runtime, "bg_task_settle_after:700");
    await waitForThreadTurnCompleted({ events, runtime, threadId: "t1" });
    expect(runtime.hasOpenBackgroundWork()).toBe(true);
    await waitForRuntimeState({
      label: "the background task settled after its turn",
      predicate: () => !runtime.hasOpenBackgroundWork(),
      runtime,
      timeoutMs: 5_000,
    });

    const graceResult = await runtime.reapIdleProviderSessions({
      idleForMs,
      nowMs: Date.now(),
    });

    expect(graceResult.reapedSessions).toEqual([]);
    expect(graceResult.retainedSessions).toEqual([
      expect.objectContaining({ threadId: "t1", reason: "idle-grace" }),
    ]);
    expect(runtime.hasThread("t1")).toBe(true);

    const result = await runtime.reapIdleProviderSessions({
      idleForMs,
      nowMs: Date.now() + idleForMs,
    });

    expect(result.reapedSessions).toEqual([
      expect.objectContaining({ providerId: "claude-code", threadId: "t1" }),
    ]);
  });

  it("marks a cold-resumed session restorable from the bridge's resume result", async () => {
    const { runtime } = setup(undefined, {
      pluginId: "provider-claude-code",
      scripted: { sessionRestorable: true },
    });

    await resumeDefaultThread(runtime, "old-prov-1", {
      providerId: "claude-code",
    });
    expect(runtime.hasThread("t1")).toBe(true);

    const result = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now(),
    });

    expect(result.reapedSessions).toEqual([
      expect.objectContaining({ providerId: "claude-code", threadId: "t1" }),
    ]);
    expect(runtime.hasThread("t1")).toBe(false);
  });

  it("keeps a cold-resumed session when the bridge's resume result is not restorable", async () => {
    const { runtime } = setup(undefined, {
      pluginId: "provider-claude-code",
      scripted: { sessionRestorable: false },
    });

    await resumeDefaultThread(runtime, "old-prov-1", {
      providerId: "claude-code",
    });
    await expect(
      runtime.reapIdleProviderSessions({ idleForMs: 0, nowMs: Date.now() }),
    ).resolves.toMatchObject({
      reapedSessions: [],
      retainedSessions: [
        expect.objectContaining({ threadId: "t1", reason: "not-restorable" }),
      ],
    });
    expect(runtime.hasThread("t1")).toBe(true);
  });

  it("keeps releasing later sessions after one release fails", async () => {
    const { runtime } = setup(undefined, {
      pluginId: "provider-claude-code",
      scripted: {
        sessionRestorable: true,
        failStopForThreadIds: ["t-stopfail-1"],
      },
    });

    for (const threadId of ["t-stopfail-1", "t2"]) {
      await startDefaultThread(runtime, {
        providerId: "claude-code",
        threadId,
      });
    }

    const result = await runtime.reapIdleProviderSessions({
      idleForMs: 0,
      nowMs: Date.now(),
    });

    expect(result.reapedSessions).toEqual([
      expect.objectContaining({ threadId: "t2" }),
    ]);
    expect(runtime.hasThread("t-stopfail-1")).toBe(true);
    expect(runtime.hasThread("t2")).toBe(false);
  });

  it("scrubs inherited Omnyo runtime env vars before spawning provider processes", async () => {
    vi.stubEnv("OMNYO_DATA_DIR", "/tmp/leaked-omnyo-data");
    vi.stubEnv("OMNYO_SERVER_PORT", "38886");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("OPENAI_API_KEY", "external-secret");
    const envScript = join(tmpDir, "env-provider.cjs");

    writeFileSync(
      envScript,
      `process.stderr.write([
        process.env.OMNYO_DATA_DIR ?? "missing",
        process.env.OMNYO_SERVER_PORT ?? "missing",
        process.env.NODE_ENV ?? "missing",
        process.env.OPENAI_API_KEY ?? "missing",
        process.env.OMNYO_THREAD_ID ?? "missing"
      ].join("|") + "\\n");
      setInterval(() => {}, 1000);`,
    );
    const stderrLines: string[] = [];

    const manager = createManager({
      env: { OMNYO_THREAD_ID: "thr_explicit" },
      onStderr: (line) => stderrLines.push(line),
      rawScriptPath: envScript,
    });

    const ensure = manager
      .ensureProvider(MANAGER_PROVIDER)
      .catch(() => undefined);

    await waitForRuntimeState({
      label: "provider env stderr",
      predicate: () => stderrLines.length > 0,
    });
    expect(stderrLines[0]).toBe(
      "missing|missing|missing|external-secret|thr_explicit",
    );
    await manager.shutdown();
    await ensure;
  });

  it("launches runtime-managed node bridges with the current executable when node is absent from PATH", async () => {
    vi.stubEnv("PATH", "");
    const { record, runtime } = setup();

    await runtime.ensureProvider({ providerId: "fake" });
    expect(record.last("initialize")).toBeDefined();
  });

  it("overlays adapter process env after inherited and runtime env", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "0");
    const envScript = join(tmpDir, "bridge-env-provider.cjs");

    writeFileSync(
      envScript,
      `process.stderr.write([
        process.env.ELECTRON_RUN_AS_NODE ?? "missing",
        process.env.BRIDGE_ONLY ?? "missing",
        process.env.OMNYO_THREAD_ID ?? "missing"
      ].join("|") + "\\n");
      setInterval(() => {}, 1000);`,
    );
    const stderrLines: string[] = [];

    const manager = createManager({
      adapterProcessEnv: {
        BRIDGE_ONLY: "bridge",
        ELECTRON_RUN_AS_NODE: "1",
      },
      env: {
        OMNYO_THREAD_ID: "thr_explicit",
        ELECTRON_RUN_AS_NODE: "runtime",
      },
      onStderr: (line) => stderrLines.push(line),
      rawScriptPath: envScript,
    });

    const ensure = manager
      .ensureProvider(MANAGER_PROVIDER)
      .catch(() => undefined);

    await waitForRuntimeState({
      label: "bridge env stderr",
      predicate: () => stderrLines.length > 0,
    });
    expect(stderrLines[0]).toBe("1|bridge|thr_explicit");
    await manager.shutdown();
    await ensure;
  });

  it("ignores provider stdout emitted after shutdown starts", async () => {
    const { events, runtime } = setup({
      env: scriptedEchoProcessEnv({ emitIdentityOnSigterm: true }),
    });

    const { providerThreadId } = await startDefaultThread(runtime);

    await waitForRuntimeState({
      label: "initial provider identity event",
      predicate: () =>
        events.some(
          (e) =>
            e.type === "thread/identity" &&
            e.providerThreadId === providerThreadId,
        ),
    });
    events.splice(0, events.length);
    await runtime.shutdown();
    await wait(25);
    expect(events).toEqual([]);
  });

  it("fails fast when the bridge artifact does not exist", async () => {
    const runtime = createAgentRuntime({
      workspacePath: tmpDir,
      onEvent: () => {},
      onToolCall: async () => ({ contentItems: [], success: true }),
    });

    runtimes.push(runtime);
    await expect(
      withBridgeLaunch(
        runtime,
        createScriptedEchoLaunch({
          modulePath: join(tmpDir, "nonexistent-bridge.mjs"),
        }),
      ).ensureProvider({ providerId: "fake" }),
    ).rejects.toThrow(/exited unexpectedly[\s\S]*Cannot find module/);
  });

  it("removes the cached provider and retries when startup skill configuration fails", async () => {
    const { record, runtime } = setup(
      {
        env: scriptedEchoProcessEnv({
          failMethods: [
            { method: "skills/configure", message: "configure failed" },
          ],
        }),
        skillRoots: [{ id: "skill-root", path: tmpDir, skills: [] }],
      },
      { pluginId: "provider-codex" },
    );

    await expect(
      startDefaultThread(runtime, { providerId: "codex" }),
    ).rejects.toThrow("configure failed");
    expect(runtime.listRunningProviders()).not.toContain("codex");
    const requestsBefore = record.read();
    expect(requestsBefore.map((r) => r.method)).toEqual([
      "initialize",
      "skills/configure",
    ]);
    expect(requestsBefore.some((r) => r.method === "thread/start")).toBe(false);

    const { record: retryRecord, runtime: retryRuntime } = setup(
      { skillRoots: [{ id: "skill-root", path: tmpDir, skills: [] }] },
      { pluginId: "provider-codex" },
    );

    await startDefaultThread(retryRuntime, {
      providerId: "codex",
      threadId: "t2",
    });
    expect(retryRuntime.listRunningProviders()).toContain("codex");
    expect(retryRecord.read().map((r) => r.method)).toEqual([
      "initialize",
      "skills/configure",
      "thread/start",
    ]);
  });

  it("fails fast on runTurn after provider has crashed", async () => {
    const exitInfo = vi.fn();

    const { runtime } = setup(
      { onProcessExit: exitInfo },
      { scripted: { exitAfter: "thread/start" } },
    );

    await startDefaultThread(runtime);
    await waitForRuntimeState({
      label: "provider process exit callback",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    await expect(runPromptTurn(runtime, "after crash")).rejects.toThrow(
      /exited|not running|no provider associated/i,
    );
  });

  it("reports a pending turn when the provider exits after acknowledging turn/start", async () => {
    const exitInfo = vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

    const { runtime } = setup(
      { onProcessExit: exitInfo },
      { scripted: { swallowTurnStart: true, exitAfter: "turn/start" } },
    );

    const { providerThreadId } = await startDefaultThread(runtime);

    await runPromptTurn(runtime, "never starts", {
      clientRequestId: "creq_2222222262",
    });
    await waitForRuntimeState({
      label: "provider process exit callback",
      predicate: () => exitInfo.mock.calls.length === 1,
    });
    expect(exitInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "fake",
        threads: [
          expect.objectContaining({
            threadId: "t1",
            providerThreadId,
            activeTurnId: null,
            pendingTurnStart: true,
            pendingRequestId: "creq_2222222262",
          }),
        ],
      }),
    );
  });

  it("concurrent ensureProvider calls do not spawn duplicate processes", async () => {
    const { record, runtime } = setup();

    await Promise.all([
      runtime.ensureProvider({ providerId: "fake" }),
      runtime.ensureProvider({ providerId: "fake" }),
      runtime.ensureProvider({ providerId: "fake" }),
    ]);
    expect(record.read().filter((r) => r.method === "initialize")).toHaveLength(
      1,
    );
    expect(runtime.listRunningProviders()).toEqual(["fake"]);
  });
});
