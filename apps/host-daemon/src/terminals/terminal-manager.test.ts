import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentRuntime } from "@omnyo/agent-runtime";
import {
  createFakeDaemonLogger as createFakeLogger,
  createTempDirRegistry,
} from "../../test/helpers/daemon-harness.js";
import type {
  HostDaemonDaemonWsMessage,
  TerminalForegroundResult,
} from "@omnyo/host-daemon-contract";
import type { HostWorkspace } from "../workspace/index.js";
import {
  createDeferredPromise,
  makeWorkspaceMergeBase,
  makeWorkspaceStatus,
} from "@omnyo/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeManager } from "../runtime-manager.js";
import { ManagedCommandReceipts } from "./managed-command-receipts.js";
import {
  ensureNodePtySpawnHelpersExecutableInPackage,
  resolveDefaultTerminalShell,
  resolveNodePtySpawnHelperPaths,
  TerminalManager,
  type ResolveTerminalShell,
  type SpawnTerminalPtyArgs,
  type TerminalPtyAdapter,
  type TerminalPtyDisposable,
  type TerminalPtyExit,
  type TerminalPtyProcess,
} from "./terminal-manager.js";

const tempDirRegistry = createTempDirRegistry("omnyo-terminal-manager-");

const DEFAULT_TERMINAL_START = { mode: "shell" } as const;

interface ResizeCall {
  cols: number;
  rows: number;
}

interface SpawnedTerminal {
  args: SpawnTerminalPtyArgs;
  pty: FakeTerminalPty;
}

interface TerminalManagerHarness {
  adapter: FakeTerminalPtyAdapter;
  manager: TerminalManager;
  messages: HostDaemonDaemonWsMessage[];
  runtime: AgentRuntime;
  runtimeManager: RuntimeManager;
  workspace: HostWorkspace;
}

interface WaitForOutputArgs {
  messages: HostDaemonDaemonWsMessage[];
  text: string;
}

type TerminalMessageObserver = (message: HostDaemonDaemonWsMessage) => void;

interface CreateHarnessOptions {
  authorizeOpen?: () => Promise<void>;
  managedCommandReceipts?: ManagedCommandReceipts;
  closeGracePeriodMs?: number;
  exitedRetentionMs?: number;
  maxExitedScrollbackBytes?: number;
  maxExitedTerminals?: number;
  onSendMessage: TerminalMessageObserver;
  resolveShell: ResolveTerminalShell;
}

interface CreateHarnessWithShellArgs {
  resolveShell: ResolveTerminalShell;
}

interface AttachTerminalArgs {
  requestId: string;
  terminalId: string;
}

type TerminalOutputChunk = Extract<
  HostDaemonDaemonWsMessage,
  { type: "terminal.output" }
>["chunk"];

type SteerTurnResult = Awaited<ReturnType<AgentRuntime["steerTurn"]>>;

function makeTempDir(prefix?: string): Promise<string> {
  return tempDirRegistry.make(prefix);
}

async function writeEmptyFile(filePath: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, "");
}

function cleanupTempDirs(): Promise<void> {
  return tempDirRegistry.cleanup();
}

class FakeTerminalPty implements TerminalPtyProcess {
  foreground(): Promise<TerminalForegroundResult> {
    return Promise.resolve({ state: "idle" });
  }

  disposeCount: number;
  exited = false;
  paused = false;
  pauseCount = 0;
  readonly killCalls: (string | null)[];
  readonly resizeCalls: ResizeCall[];
  readonly writeCalls: (Buffer | string)[];
  private readonly dataListeners: ((data: string) => void)[];
  private readonly exitListeners: ((event: TerminalPtyExit) => void)[];
  private readonly registeredDataListeners: ((data: string) => void)[];
  private readonly registeredExitListeners: ((
    event: TerminalPtyExit,
  ) => void)[];

  constructor() {
    this.disposeCount = 0;
    this.killCalls = [];
    this.resizeCalls = [];
    this.writeCalls = [];
    this.dataListeners = [];
    this.exitListeners = [];
    this.registeredDataListeners = [];
    this.registeredExitListeners = [];
  }

  dispose(): void {
    this.disposeCount += 1;
  }

  hasExited(): boolean {
    return this.exited;
  }

  pause(): void {
    this.paused = true;
    this.pauseCount += 1;
  }

  resume(): void {
    this.paused = false;
  }

  kill(signal?: string): void {
    this.killCalls.push(signal ?? null);
  }

  onData(listener: (data: string) => void): TerminalPtyDisposable {
    this.dataListeners.push(listener);
    this.registeredDataListeners.push(listener);

    return {
      dispose: () => {
        const index = this.dataListeners.indexOf(listener);

        if (index >= 0) {
          this.dataListeners.splice(index, 1);
        }
      },
    };
  }

  onExit(listener: (event: TerminalPtyExit) => void): TerminalPtyDisposable {
    this.exitListeners.push(listener);
    this.registeredExitListeners.push(listener);

    return {
      dispose: () => {
        const index = this.exitListeners.indexOf(listener);

        if (index >= 0) {
          this.exitListeners.splice(index, 1);
        }
      },
    };
  }

  resize(cols: number, rows: number): void {
    this.resizeCalls.push({ cols, rows });
  }

  write(data: Buffer | string): void {
    this.writeCalls.push(data);
  }

  emitData(data: string): void {
    for (const listener of this.dataListeners) {
      listener(data);
    }
  }

  emitExit(exitCode: number): void {
    for (const listener of [...this.exitListeners]) {
      listener({ exitCode });
    }
  }

  emitStaleData(data: string): void {
    for (const listener of [...this.registeredDataListeners]) {
      listener(data);
    }
  }

  emitStaleExit(exitCode: number): void {
    for (const listener of [...this.registeredExitListeners]) {
      listener({ exitCode });
    }
  }
}

class FakeTerminalPtyAdapter implements TerminalPtyAdapter {
  readonly spawned: SpawnedTerminal[];

  constructor() {
    this.spawned = [];
  }

  spawn(args: SpawnTerminalPtyArgs): TerminalPtyProcess {
    const pty = new FakeTerminalPty();
    this.spawned.push({ args, pty });

    return pty;
  }
}

function createFakeRuntime(): AgentRuntime {
  const steerTurnResult: SteerTurnResult = { status: "steered" };

  return {
    ensureProvider: vi.fn(async () => undefined),
    startThread: vi.fn(async () => ({
      providerThreadId: "provider-thread",
    })),
    prepareThreadRewind: vi.fn(async () => ({
      providerThreadId: "provider-thread-rewind",
    })),
    discardThreadRewind: vi.fn(async () => undefined),
    resumeThread: vi.fn(async () => ({
      providerThreadId: "provider-thread",
    })),
    runTurn: vi.fn(async () => ({ status: "started" as const })),
    steerTurn: vi.fn(async () => steerTurnResult),
    stopThread: vi.fn(async () => ({ providerCheckpointId: null })),
    setThreadSpeed: vi.fn(async () => undefined),
    clearThreadGoal: vi.fn(async () => ({ cleared: true })),
    renameThread: vi.fn(async () => undefined),
    archiveThread: vi.fn(async () => undefined),
    unarchiveThread: vi.fn(async () => undefined),
    listModels: vi.fn(async () => ({ models: [], selectedOnlyModels: [] })),
    providerHealth: vi.fn(async () => ({ supported: false as const })),
    providerUsage: vi.fn(async () => ({ supported: false as const })),
    providerInstallationStatus: vi.fn(async () => {
      throw new Error("Unexpected provider installation status call");
    }),
    providerInstallationRun: vi.fn(async () => {
      throw new Error("Unexpected provider installation run call");
    }),
    listRunningProviders: vi.fn(() => []),
    getActiveTurnId: vi.fn(() => null),
    waitForActiveTurn: vi.fn(async () => null),
    getProviderSession: vi.fn(() => null),
    reapIdleProviderSessions: vi.fn(async () => ({
      reapedSessions: [],
      retainedSessions: [],
    })),
    hasThread: vi.fn(() => false),
    getLiveThreadIds: vi.fn(() => []),
    hasOpenBackgroundWork: vi.fn(() => false),
    listOpenBackgroundWork: vi.fn(() => []),
    reconfigureSkillRoots: vi.fn(async () => ({
      appliedToEveryProvider: false,
    })),
    updateAdditionalWorkspaceWriteRoots: vi.fn(),
    shutdown: vi.fn(async () => undefined),
  };
}

function createFakeWorkspace(path: string): HostWorkspace {
  return {
    path,
    isGitRepo: true,
    isWorktree: false,
    getCurrentBranch: vi.fn(async () => "main"),
    getHeadSha: vi.fn(async () => "commit-1"),
    getLocalStateFingerprint: vi.fn(async () => "local-1"),
    getSharedGitRefsFingerprint: vi.fn(async () => "refs-1"),
    getAdditionalWorkspaceWriteRoots: vi.fn(async () => []),
    getStatus: vi.fn(async () =>
      makeWorkspaceStatus({
        mergeBase: makeWorkspaceMergeBase(),
      }),
    ),
    getDefaultBranch: vi.fn(async () => "main"),
    getDiff: vi.fn(async () => ({
      diff: "",
      files: "",
      mergeBaseRef: null,
      shortstat: "",
      truncated: false,
    })),
    diffFiles: vi.fn(async () => ({
      files: [],
      shortstat: "",
      mergeBaseRef: null,
      truncated: false,
    })),
    diffPatch: vi.fn(async () => []),
    getPullRequest: vi.fn(async () => ({ outcome: "none" as const })),
    commit: vi.fn(async () => ({
      commitSha: "commit-1",
      commitSubject: "commit",
    })),
    runPullRequestAction: vi.fn(async () => undefined),
  };
}

function createHarness(): TerminalManagerHarness {
  return createHarnessWithShell({
    resolveShell: async () => "/bin/zsh",
  });
}

function createHarnessWithShell(
  args: CreateHarnessWithShellArgs,
): TerminalManagerHarness {
  return createHarnessWithOptions({
    onSendMessage: () => undefined,
    resolveShell: args.resolveShell,
  });
}

function createHarnessWithOptions(
  args: CreateHarnessOptions,
): TerminalManagerHarness {
  const adapter = new FakeTerminalPtyAdapter();
  const messages: HostDaemonDaemonWsMessage[] = [];
  const runtime = createFakeRuntime();
  const workspace = createFakeWorkspace("/tmp/terminal-workspace");

  const runtimeManager = new RuntimeManager({
    workspaceUnscopedWriterActivity: () =>
      manager.getDirectAccessActivityCount(),
    createRuntime: () => runtime,
    provisionWorkspace: async () => workspace,
    shellEnv: {
      TEST_BASE_ENV: "1",
    },
  });

  const manager = new TerminalManager({
    authorizeOpen: args.authorizeOpen,
    managedCommandReceipts: args.managedCommandReceipts,
    closeGracePeriodMs: args.closeGracePeriodMs,
    exitedRetentionMs: args.exitedRetentionMs,
    maxExitedScrollbackBytes: args.maxExitedScrollbackBytes,
    maxExitedTerminals: args.maxExitedTerminals,
    logger: createFakeLogger(),
    ptyAdapter: adapter,
    resolveShell: args.resolveShell,
    runtimeManager,
    sendMessage: (message) => {
      messages.push(message);
      args.onSendMessage(message);

      return true;
    },
  });

  return {
    adapter,
    manager,
    messages,
    runtime,
    runtimeManager,
    workspace,
  };
}

async function streamTerminalOutput(
  manager: TerminalManager,
  terminalId = "term-1",
): Promise<void> {
  await manager.handleMessage({
    type: "terminal.stream",
    terminalId,
    enabled: true,
  });
}

function collectTerminalOutput(messages: HostDaemonDaemonWsMessage[]): string {
  return messages
    .flatMap((message) =>
      message.type === "terminal.output"
        ? [Buffer.from(message.chunk.dataBase64, "base64").toString("utf8")]
        : [],
    )
    .join("");
}

async function waitForOutputContaining(args: WaitForOutputArgs): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (collectTerminalOutput(args.messages).includes(args.text)) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error(
    `Timed out waiting for terminal output: ${args.text}\nCurrent output:\n${collectTerminalOutput(args.messages)}\nMessages:\n${JSON.stringify(args.messages)}`,
  );
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function openTerminal(
  harness: TerminalManagerHarness,
  contributedEnv: import("@omnyo/host-daemon-contract").HostDaemonContributedEnvEntry[] = [],
): Promise<FakeTerminalPty> {
  await harness.manager.handleMessage({
    type: "terminal.open",
    contributedEnv,
    requestId: "open-1",
    terminalId: "term-1",
    threadId: "thr-1",
    target: {
      kind: "workspace",
      environmentId: "env-1",
      workspaceContext: {
        workspacePath: "/tmp/terminal-workspace",
      },
    },
    cols: 100,
    rows: 30,
    start: DEFAULT_TERMINAL_START,
  });
  const spawned = harness.adapter.spawned[0];

  if (!spawned) {
    throw new Error("Expected terminal PTY to spawn");
  }

  return spawned.pty;
}

async function openTerminalWithId(
  harness: TerminalManagerHarness,
  terminalId: string,
): Promise<FakeTerminalPty> {
  const spawnedBefore = harness.adapter.spawned.length;
  await harness.manager.handleMessage({
    type: "terminal.open",
    contributedEnv: [],
    requestId: `open-${terminalId}`,
    terminalId,
    threadId: "thr-1",
    target: {
      kind: "workspace",
      environmentId: "env-1",
      workspaceContext: {
        workspacePath: "/tmp/terminal-workspace",
      },
    },
    cols: 100,
    rows: 30,
    start: DEFAULT_TERMINAL_START,
  });
  const spawned = harness.adapter.spawned[spawnedBefore];

  if (!spawned) {
    throw new Error(`Expected terminal PTY to spawn for ${terminalId}`);
  }

  return spawned.pty;
}

async function attachTerminal(
  harness: TerminalManagerHarness,
  args: AttachTerminalArgs,
): Promise<void> {
  await harness.manager.handleMessage({
    type: "terminal.attach",
    requestId: args.requestId,
    terminalId: args.terminalId,
    sinceSeq: 0,
    tailBytes: 4 * 1024 * 1024,
  });
}

function terminalNotFoundError(
  args: AttachTerminalArgs,
): HostDaemonDaemonWsMessage {
  return {
    type: "terminal.error",
    requestId: args.requestId,
    terminalId: args.terminalId,
    code: "terminal_not_found",
    message: "Terminal session is not open",
  };
}

function textChunk(text: string, seq: number): TerminalOutputChunk {
  return {
    seq,
    dataBase64: Buffer.from(text, "utf8").toString("base64"),
  };
}

function managedOpen(code: string, timeoutMs = 10_000) {
  return {
    type: "terminal.open" as const,
    contributedEnv: [],
    requestId: "open-1",
    terminalId: "term-1",
    target: { kind: "host_path" as const, cwd: process.cwd() },
    cols: 80,
    rows: 24,
    start: {
      mode: "argv" as const,
      argv: [process.execPath, "-e", code, "literal $value & *"],
      timeoutMs,
    },
  };
}

describe("TerminalManager", () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await cleanupTempDirs();
  });

  it("preserves managed argv and replays the original exit without re-execution until acknowledged", async () => {
    const dataDir = await makeTempDir();
    const logger = createFakeLogger();

    const receipts = new ManagedCommandReceipts(
      dataDir,
      "host",
      "first",
      logger,
    );

    const harness = createHarnessWithOptions({
      managedCommandReceipts: receipts,
      resolveShell: async () => {
        throw new Error("must not resolve a shell");
      },
      onSendMessage: () => undefined,
    });

    const open = managedOpen(
      "console.log(process.argv[1]); process.exitCode = 7",
    );

    try {
      await harness.manager.handleMessage(open);
      await streamTerminalOutput(harness.manager);
      await vi.waitFor(
        () =>
          expect(harness.messages).toContainEqual(
            expect.objectContaining({
              type: "terminal.exited",
              exitCode: 7,
              timedOut: false,
              treeTermination: "confirmed",
              daemonInstanceId: "first",
            }),
          ),
        { timeout: 15_000 },
      );
      expect(collectTerminalOutput(harness.messages)).toContain(
        "literal $value & *",
      );
      await harness.manager.handleMessage(open);
      await harness.manager.handleMessage({
        type: "terminal.close",
        terminalId: "term-1",
        reason: "user",
      });
      expect(
        harness.messages.filter((m) => m.type === "terminal.opened"),
      ).toHaveLength(1);
      expect(
        harness.messages.filter((m) => m.type === "terminal.exited"),
      ).toHaveLength(1);

      const restored = new ManagedCommandReceipts(
        dataDir,
        "host",
        "second",
        logger,
      );

      const replay = vi.fn();
      await restored.replay(replay);
      expect(replay).toHaveBeenCalledWith(
        harness.messages.find((m) => m.type === "terminal.exited"),
      );
      await restored.acknowledge("term-1");
      await restored.replay(replay);
      expect(replay).toHaveBeenCalledTimes(1);
    } finally {
      await harness.manager.shutdownAll();
      harness.manager.dispose();
    }
  }, 30_000);

  it.each(["timeout", "close", "shutdown", "leader exit"])(
    "confirms the whole owned group is gone after %s",
    async (reason) => {
      const harness = createHarnessWithOptions({
        closeGracePeriodMs: 100,
        resolveShell: async () => "/bin/sh",
        onSendMessage: () => undefined,
      });

      const command = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 25000)"], {stdio:"ignore"});
      console.log("descendant:" + child.pid);
      ${reason === "leader exit" ? "child.unref();" : ""}
    `;

      try {
        await harness.manager.handleMessage(
          managedOpen(command, reason === "timeout" ? 3500 : 15_000),
        );
        await streamTerminalOutput(harness.manager);
        await waitForOutputContaining({
          messages: harness.messages,
          text: "descendant:",
        });

        const pid = Number(
          /descendant:(\d+)/u.exec(
            collectTerminalOutput(harness.messages),
          )?.[1],
        );

        expect(pid).toBeGreaterThan(1);

        if (reason === "close")
          await harness.manager.handleMessage({
            type: "terminal.close",
            terminalId: "term-1",
            reason: "user",
          });

        if (reason === "shutdown") await harness.manager.shutdownAll();
        await vi.waitFor(
          () =>
            expect(harness.messages).toContainEqual(
              expect.objectContaining({
                type: "terminal.exited",
                exitCode: reason === "leader exit" ? 0 : null,
                timedOut: reason === "timeout",
                treeTermination: "confirmed",
              }),
            ),
          { timeout: 10_000 },
        );
        expect(() => process.kill(pid, 0)).toThrow();
        expect(
          harness.messages.filter((m) => m.type === "terminal.exited"),
        ).toHaveLength(1);
      } finally {
        await harness.manager.shutdownAll();
        harness.manager.dispose();
      }
    },
    30_000,
  );

  it("cancels a managed open awaiting authorization before it can dispatch", async () => {
    const gate = createDeferredPromise<void>();

    const harness = createHarnessWithOptions({
      authorizeOpen: () => gate.promise,
      resolveShell: async () => "/bin/sh",
      onSendMessage: () => undefined,
    });

    const opening = harness.manager.handleMessage(
      managedOpen("process.exit(0)"),
    );

    const closing = harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-1",
      reason: "user",
    });

    gate.resolve();
    await Promise.all([opening, closing]);
    expect(harness.messages).toEqual([
      expect.objectContaining({ type: "terminal.error", notStarted: true }),
      expect.objectContaining({
        type: "terminal.exited",
        exitCode: null,
        treeTermination: "confirmed",
      }),
    ]);
  });

  it("distinguishes a pre-spawn denial from an unknown close", async () => {
    const harness = createHarness();
    const open = managedOpen("process.exit(0)");
    open.target.cwd = "not-absolute";
    await harness.manager.handleMessage(open);
    expect(harness.messages).toEqual([
      expect.objectContaining({ type: "terminal.error", notStarted: true }),
      expect.objectContaining({
        type: "terminal.exited",
        exitCode: null,
        treeTermination: "confirmed",
      }),
    ]);
    await harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-1",
      reason: "user",
    });
    expect(harness.messages).toHaveLength(2);
    expect(harness.adapter.spawned).toHaveLength(0);
  });

  it("opens a PTY in the workspace and keeps the environment active", async () => {
    const harness = createHarness();
    await openTerminal(harness);

    expect(harness.adapter.spawned).toHaveLength(1);
    expect(harness.adapter.spawned[0]?.args).toMatchObject({
      cols: 100,
      cwd: "/tmp/terminal-workspace",
      file: "/bin/zsh",
      rows: 30,
    });
    expect(harness.adapter.spawned[0]?.args.env).toMatchObject({
      TEST_BASE_ENV: "1",
      OMNYO_TERMINAL_SESSION_ID: "term-1",
      COLORTERM: "truecolor",
      DISABLE_AUTO_TITLE: "true",
      FORCE_HYPERLINK: "1",
      PROMPT_EOL_MARK: "",
      TERM: "xterm-256color",
    });
    expect(harness.messages).toContainEqual(
      expect.objectContaining({
        type: "terminal.opened",
        terminalId: "term-1",
        initialCwd: "/tmp/terminal-workspace",
        title: "zsh",
      }),
    );
    expect(harness.runtimeManager.get("env-1")?.terminals.has("term-1")).toBe(
      true,
    );
    await harness.runtimeManager.replaceBaseShellEnv({ TEST_BASE_ENV: "2" });
    expect(harness.runtimeManager.get("env-1")).toBeDefined();
    expect(harness.runtime.shutdown).not.toHaveBeenCalled();
  });

  it("injects host credentials into a PTY and forwards terminal output as-is", async () => {
    const harness = createHarness();

    const pty = await openTerminal(harness, [
      {
        name: "GH_TOKEN",
        value: "terminal-private-token",
        source: { core: "machine-git" },
        reason: "Git",
      },
    ]);

    expect(harness.adapter.spawned[0]?.args.env.GH_TOKEN).toBe(
      "terminal-private-token",
    );
    await streamTerminalOutput(harness.manager);
    pty.emitData("terminal-private-token");
    await waitForOutputContaining({
      messages: harness.messages,
      text: "terminal-private-token",
    });
    expect(collectTerminalOutput(harness.messages)).toContain(
      "terminal-private-token",
    );
  });

  it("opens a command PTY through the resolved shell", async () => {
    const harness = createHarness();

    await harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-command",
      terminalId: "term-command",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: { mode: "command", command: "pnpm dev" },
    });

    expect(harness.adapter.spawned[0]?.args).toMatchObject({
      args: ["-lc", "pnpm dev"],
      file: "/bin/zsh",
    });
    expect(harness.messages).toContainEqual(
      expect.objectContaining({
        type: "terminal.opened",
        terminalId: "term-command",
        title: "pnpm dev",
      }),
    );
    expect(
      harness.runtimeManager.get("env-1")?.terminals.has("term-command"),
    ).toBe(true);

    const wideCommand = "调".repeat(100);
    await harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-wide-command",
      terminalId: "term-wide-command",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: { mode: "command", command: wideCommand },
    });
    expect(harness.messages).toContainEqual(
      expect.objectContaining({
        type: "terminal.opened",
        terminalId: "term-wide-command",
        title: `${"调".repeat(38)}...`,
      }),
    );

    await harness.runtimeManager.replaceBaseShellEnv({ TEST_BASE_ENV: "2" });
    expect(harness.runtimeManager.get("env-1")).toBeDefined();
    expect(harness.runtime.shutdown).not.toHaveBeenCalled();
  });

  it("opens a PTY in a host path without an environment", async () => {
    const cwd = await makeTempDir("omnyo-terminal-host-path-");
    const harness = createHarness();

    await harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-host-path",
      terminalId: "term-host-path",
      target: {
        kind: "host_path",
        cwd,
      },
      cols: 80,
      rows: 24,
      start: DEFAULT_TERMINAL_START,
    });

    expect(harness.adapter.spawned).toHaveLength(1);
    expect(harness.adapter.spawned[0]?.args).toMatchObject({
      cols: 80,
      cwd,
      rows: 24,
    });
    expect(harness.messages).toContainEqual(
      expect.objectContaining({
        type: "terminal.opened",
        terminalId: "term-host-path",
        initialCwd: cwd,
      }),
    );
    expect(harness.runtimeManager.get("env-1")).toBeUndefined();
  });

  it("opens a host-path PTY in the home directory when no cwd is provided", async () => {
    const harness = createHarness();
    const expectedCwd = os.homedir();

    await harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-host-home",
      terminalId: "term-host-home",
      target: {
        kind: "host_path",
        cwd: null,
      },
      cols: 80,
      rows: 24,
      start: DEFAULT_TERMINAL_START,
    });

    expect(harness.adapter.spawned).toHaveLength(1);
    expect(harness.adapter.spawned[0]?.args).toMatchObject({
      cwd: expectedCwd,
    });
    expect(harness.messages).toContainEqual(
      expect.objectContaining({
        type: "terminal.opened",
        terminalId: "term-host-home",
        initialCwd: expectedCwd,
      }),
    );
    expect(harness.runtimeManager.get("env-1")).toBeUndefined();
  });

  it("closes a terminal after an in-progress open finishes", async () => {
    const shell = createDeferredPromise<string>();
    let resolveShellCalls = 0;

    const harness = createHarnessWithShell({
      resolveShell: () => {
        resolveShellCalls += 1;

        return shell.promise;
      },
    });

    const openPromise = harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-1",
      terminalId: "term-1",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });

    await vi.waitFor(() => expect(resolveShellCalls).toBe(1));

    const closePromise = harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-1",
      reason: "user",
    });

    expect(harness.adapter.spawned).toHaveLength(0);
    shell.resolve("/bin/zsh");
    await Promise.all([openPromise, closePromise]);

    const pty = harness.adapter.spawned[0]?.pty;

    if (!pty) {
      throw new Error("Expected terminal PTY to spawn");
    }

    expect(harness.adapter.spawned).toHaveLength(1);
    expect(pty.killCalls).toEqual([null]);

    pty.emitExit(0);
    await vi.waitFor(() =>
      expect(
        harness.messages.filter(
          (message) => message.type === "terminal.exited",
        ),
      ).toEqual([
        {
          type: "terminal.exited",
          terminalId: "term-1",
          exitCode: 0,
          closeReason: "user",
        },
      ]),
    );
  });

  it("shuts down terminals after in-progress opens finish", async () => {
    const shell = createDeferredPromise<string>();
    let resolveShellCalls = 0;

    const harness = createHarnessWithShell({
      resolveShell: () => {
        resolveShellCalls += 1;

        return shell.promise;
      },
    });

    const openPromise = harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-1",
      terminalId: "term-1",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });

    await vi.waitFor(() => expect(resolveShellCalls).toBe(1));

    const shutdownPromise = harness.manager.shutdownAll();
    shell.resolve("/bin/zsh");
    await Promise.all([openPromise, shutdownPromise]);

    const pty = harness.adapter.spawned[0]?.pty;

    if (!pty) {
      throw new Error("Expected terminal PTY to spawn");
    }

    expect(pty.killCalls).toEqual([null]);
    expect(
      harness.messages.filter((message) => message.type === "terminal.exited"),
    ).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-1",
        exitCode: null,
        closeReason: "daemon-disconnect",
      },
    ]);
  });

  it("serializes PTY exits behind already queued terminal messages", async () => {
    const shell = createDeferredPromise<string>();
    let resolveShellCalls = 0;
    let exitOnOpened = false;
    let harness: TerminalManagerHarness | null = null;
    harness = createHarnessWithOptions({
      onSendMessage: (message) => {
        if (!exitOnOpened || message.type !== "terminal.opened") {
          return;
        }

        const currentHarness = harness;
        const pty = currentHarness?.adapter.spawned[0]?.pty;

        if (!pty) {
          throw new Error("Expected terminal PTY to spawn");
        }

        pty.emitExit(0);
      },
      resolveShell: () => {
        resolveShellCalls += 1;

        return shell.promise;
      },
    });

    const firstOpenPromise = harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-1",
      terminalId: "term-1",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });

    await vi.waitFor(() => expect(resolveShellCalls).toBe(1));

    const secondOpenPromise = harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-2",
      terminalId: "term-1",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });

    exitOnOpened = true;
    shell.resolve("/bin/zsh");
    await Promise.all([firstOpenPromise, secondOpenPromise]);

    expect(harness.adapter.spawned).toHaveLength(1);
    expect(resolveShellCalls).toBe(1);
    await vi.waitFor(() =>
      expect(
        harness.messages.filter(
          (message) =>
            message.type === "terminal.opened" ||
            message.type === "terminal.error" ||
            message.type === "terminal.exited",
        ),
      ).toEqual([
        expect.objectContaining({
          type: "terminal.opened",
          requestId: "open-1",
          terminalId: "term-1",
        }),
        {
          type: "terminal.error",
          requestId: "open-2",
          terminalId: "term-1",
          code: "terminal_exists",
          message: "Terminal session is already open",
        },
        {
          type: "terminal.exited",
          terminalId: "term-1",
          exitCode: 0,
          closeReason: "process-exit",
        },
      ]),
    );
  });

  it("rejects terminal opens when the loaded runtime path differs from workspaceContext", async () => {
    const harness = createHarness();
    await harness.runtimeManager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: "/tmp/terminal-workspace",
    });

    await harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-stale",
      terminalId: "term-stale",
      threadId: "thr-1",
      target: {
        kind: "workspace",
        environmentId: "env-1",
        workspaceContext: {
          workspacePath: "/tmp/stale-terminal-workspace",
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });

    expect(harness.adapter.spawned).toHaveLength(0);
    expect(harness.messages).toEqual([
      {
        type: "terminal.error",
        requestId: "open-stale",
        terminalId: "term-stale",
        code: "workspace_type_mismatch",
        message:
          "Loaded environment env-1 is bound to /tmp/terminal-workspace, not /tmp/stale-terminal-workspace",
      },
    ]);
  });

  it("scrubs inherited Omnyo runtime env vars before spawning a terminal", async () => {
    vi.stubEnv("OMNYO_DATA_DIR", "/tmp/leaked-omnyo-data");
    vi.stubEnv("OMNYO_HOST_DAEMON_PORT", "38887");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("OMNYO_TERMINAL_SESSION_ID", "other-parent-terminal");
    vi.stubEnv("OPENAI_API_KEY", "external-secret");

    const harness = createHarness();
    await harness.runtimeManager.replaceBaseShellEnv({
      TEST_BASE_ENV: "1",
      OMNYO_TERMINAL_SESSION_ID: "other-workspace-terminal",
    });
    await openTerminal(harness);

    const env = harness.adapter.spawned[0]?.args.env;
    expect(env).toMatchObject({
      TEST_BASE_ENV: "1",
      OMNYO_TERMINAL_SESSION_ID: "term-1",
      OPENAI_API_KEY: "external-secret",
    });
    expect(env?.OMNYO_DATA_DIR).toBeUndefined();
    expect(env?.OMNYO_HOST_DAEMON_PORT).toBeUndefined();
    expect(env?.NODE_ENV).toBeUndefined();
  });

  it("makes every available node-pty spawn-helper executable", async () => {
    const logger = createFakeLogger();
    const packageDirectory = await makeTempDir("omnyo-node-pty-package-");

    const buildNativePath = path.join(
      packageDirectory,
      "build",
      "Release",
      "pty.node",
    );

    const buildHelperPath = path.join(
      packageDirectory,
      "build",
      "Release",
      "spawn-helper",
    );

    const prebuildHelperPath = path.join(
      packageDirectory,
      "prebuilds",
      `${process.platform}-${process.arch}`,
      "spawn-helper",
    );

    await writeEmptyFile(buildNativePath);
    await writeEmptyFile(buildHelperPath);
    await fs.chmod(buildHelperPath, 0o644);
    await writeEmptyFile(
      path.join(
        packageDirectory,
        "prebuilds",
        `${process.platform}-${process.arch}`,
        "pty.node",
      ),
    );
    await writeEmptyFile(prebuildHelperPath);
    await fs.chmod(prebuildHelperPath, 0o644);

    expect(resolveNodePtySpawnHelperPaths({ packageDirectory })).toEqual([
      buildHelperPath,
      prebuildHelperPath,
    ]);

    ensureNodePtySpawnHelpersExecutableInPackage({
      logger,
      packageDirectory,
    });

    if (process.platform !== "win32") {
      const buildHelperMode = (await fs.stat(buildHelperPath)).mode;
      const prebuildHelperMode = (await fs.stat(prebuildHelperPath)).mode;
      expect(buildHelperMode & 0o111).not.toBe(0);
      expect(prebuildHelperMode & 0o111).not.toBe(0);
    }

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs and skips when no node-pty spawn-helper is present", async () => {
    const logger = createFakeLogger();
    const packageDirectory = await makeTempDir("omnyo-node-pty-package-");

    const buildHelperPath = path.join(
      packageDirectory,
      "build",
      "Release",
      "spawn-helper",
    );

    const prebuildHelperPath = path.join(
      packageDirectory,
      "prebuilds",
      `${process.platform}-${process.arch}`,
      "spawn-helper",
    );

    await writeEmptyFile(
      path.join(packageDirectory, "build", "Release", "pty.node"),
    );
    await writeEmptyFile(
      path.join(
        packageDirectory,
        "prebuilds",
        `${process.platform}-${process.arch}`,
        "pty.node",
      ),
    );

    expect(() =>
      ensureNodePtySpawnHelpersExecutableInPackage({
        logger,
        packageDirectory,
      }),
    ).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith({
      component: "terminal-manager",
      msg: "no node-pty spawn-helper found at known paths",
      searched: expect.arrayContaining([buildHelperPath, prebuildHelperPath]),
    });
  });

  it("keeps unsubscribed output in bounded local scrollback and sends later output only while subscribed", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    for (let index = 0; index < 80; index += 1)
      pty.emitData("x".repeat(64 * 1024));
    pty.emitData("latest");

    await attachTerminal(harness, {
      requestId: "unsubscribed",
      terminalId: "term-1",
    });
    expect(collectTerminalOutput(harness.messages)).toBe("");
    expect(pty.pauseCount).toBe(0);

    const replay = harness.messages.find(
      (message) => message.type === "terminal.replay",
    );

    const replayText = replay?.chunks
      .map((chunk) => Buffer.from(chunk.dataBase64, "base64").toString())
      .join("");

    expect(replayText?.length).toBeLessThanOrEqual(4 * 1024 * 1024);
    expect(replayText?.endsWith("latest")).toBe(true);

    await streamTerminalOutput(harness.manager);
    pty.emitData("live");
    await vi.waitFor(() =>
      expect(collectTerminalOutput(harness.messages)).toBe("live"),
    );
    harness.manager.releaseOutputStreams();
    pty.emitData("detached");
    await attachTerminal(harness, { requestId: "again", terminalId: "term-1" });
    expect(collectTerminalOutput(harness.messages)).toBe("live");
  });

  it("forwards output and replays scrollback on attach", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await streamTerminalOutput(harness.manager);

    pty.emitData("hello");
    pty.emitData("\n");
    await harness.manager.handleMessage({
      type: "terminal.attach",
      requestId: "attach-1",
      terminalId: "term-1",
      sinceSeq: 0,
      tailBytes: 4 * 1024 * 1024,
    });

    expect(
      harness.messages.filter((message) => message.type === "terminal.output"),
    ).toEqual([
      {
        type: "terminal.output",
        terminalId: "term-1",
        chunk: {
          seq: 0,
          dataBase64: Buffer.from("hello\n", "utf8").toString("base64"),
        },
      },
    ]);
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-1",
      terminalId: "term-1",
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("hello\n", "utf8").toString("base64"),
        },
      ],
      replayStartSeq: 0,
      nextSeq: 1,
    });
  });

  it("flushes the first output after an idle period without the batch delay", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await streamTerminalOutput(harness.manager);
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setImmediate",
        "clearImmediate",
        "performance",
      ],
    });
    await vi.advanceTimersByTimeAsync(4);

    pty.emitData("a");
    await vi.advanceTimersByTimeAsync(0);

    expect(collectTerminalOutput(harness.messages)).toBe("a");

    pty.emitData("b");
    await vi.advanceTimersByTimeAsync(3);

    expect(collectTerminalOutput(harness.messages)).toBe("a");
    await vi.advanceTimersByTimeAsync(1);
    expect(collectTerminalOutput(harness.messages)).toBe("ab");

    await vi.advanceTimersByTimeAsync(4);
    pty.emitData("c");
    await vi.advanceTimersByTimeAsync(0);
    expect(collectTerminalOutput(harness.messages)).toBe("abc");
  });

  it("pauses the PTY a window ahead of acknowledged output and resumes on acknowledgement", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await harness.manager.handleMessage({
      type: "terminal.stream",
      terminalId: "term-1",
      enabled: true,
    });
    const chunk = "x".repeat(64 * 1024);

    for (let index = 0; index < 16; index += 1) {
      pty.emitData(chunk);
    }

    expect(pty.paused).toBe(false);
    pty.emitData(chunk);
    expect(pty.paused).toBe(true);

    await harness.manager.handleMessage({
      type: "terminal.ack",
      terminalId: "term-1",
      nextSeq: 8,
    });
    expect(pty.paused).toBe(true);
    await harness.manager.handleMessage({
      type: "terminal.ack",
      terminalId: "term-1",
      nextSeq: 9,
    });
    expect(pty.paused).toBe(false);
  });

  it("resumes a paused PTY whose process exited so node-pty can drain it", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await harness.manager.handleMessage({
      type: "terminal.stream",
      terminalId: "term-1",
      enabled: true,
    });

    for (let index = 0; index < 17; index += 1) {
      pty.emitData("x".repeat(64 * 1024));
    }

    expect(pty.paused).toBe(true);

    pty.exited = true;

    await vi.waitFor(() => {
      expect(pty.paused).toBe(false);
    });
  });

  it("stops pacing every PTY when the server connection is released", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await harness.manager.handleMessage({
      type: "terminal.stream",
      terminalId: "term-1",
      enabled: true,
    });

    for (let index = 0; index < 17; index += 1) {
      pty.emitData("x".repeat(64 * 1024));
    }

    expect(pty.paused).toBe(true);

    harness.manager.releaseOutputStreams();

    for (let index = 0; index < 17; index += 1) {
      pty.emitData("x".repeat(64 * 1024));
    }

    expect(pty.paused).toBe(false);
    expect(pty.pauseCount).toBe(1);
  });

  it("keeps a retained terminal read-only after it exits", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    pty.emitData("build failed\n");
    pty.emitExit(1);
    await harness.manager.handleMessage({
      type: "terminal.input",
      terminalId: "term-1",
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    await harness.manager.handleMessage({
      type: "terminal.resize",
      terminalId: "term-1",
      cols: 120,
      rows: 40,
    });
    pty.emitStaleData("after exit\n");
    await attachTerminal(harness, {
      requestId: "attach-read-only",
      terminalId: "term-1",
    });

    expect(pty.writeCalls).toEqual([]);
    expect(pty.resizeCalls).toEqual([]);
    expect(harness.messages).toContainEqual({
      type: "terminal.exited",
      terminalId: "term-1",
      exitCode: 1,
      closeReason: "process-exit",
    });
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-read-only",
      terminalId: "term-1",
      chunks: [textChunk("build failed\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });
  });

  it("serves read-only attach on an exited session without waiting behind a blocked open", async () => {
    let releaseShell!: () => void;

    const shellGate = new Promise<void>((resolve) => {
      releaseShell = resolve;
    });

    let blockShell = false;

    const harness = createHarnessWithOptions({
      exitedRetentionMs: 60_000,
      onSendMessage: () => undefined,
      resolveShell: async () => {
        if (blockShell) await shellGate;

        return "/bin/zsh";
      },
    });

    const pty = await openTerminal(harness);
    pty.emitData("exited output\n");
    pty.emitExit(0);

    blockShell = true;

    const pendingOpen = harness.manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "reopen-blocked",
      terminalId: "term-1",
      target: { kind: "host_path", cwd: os.tmpdir() },
      cols: 80,
      rows: 24,
      start: DEFAULT_TERMINAL_START,
    });

    await attachTerminal(harness, {
      requestId: "attach-unblocked",
      terminalId: "term-1",
    });

    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-unblocked",
      terminalId: "term-1",
      chunks: [textChunk("exited output\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });

    releaseShell();
    await pendingOpen;
  });

  it("forgets retained scrollback once the retention window passes", async () => {
    vi.useFakeTimers();

    const harness = createHarnessWithOptions({
      exitedRetentionMs: 60_000,
      onSendMessage: () => undefined,
      resolveShell: async () => "/bin/zsh",
    });

    const pty = await openTerminal(harness);

    pty.emitData("build failed\n");
    pty.emitExit(1);
    await vi.advanceTimersByTimeAsync(59_000);
    await attachTerminal(harness, {
      requestId: "attach-before-expiry",
      terminalId: "term-1",
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await attachTerminal(harness, {
      requestId: "attach-after-expiry",
      terminalId: "term-1",
    });

    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-before-expiry",
      terminalId: "term-1",
      chunks: [textChunk("build failed\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });
    expect(harness.messages).toContainEqual(
      terminalNotFoundError({
        requestId: "attach-after-expiry",
        terminalId: "term-1",
      }),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("evicts the oldest retained terminal past the retained terminal cap", async () => {
    const harness = createHarnessWithOptions({
      maxExitedTerminals: 1,
      onSendMessage: () => undefined,
      resolveShell: async () => "/bin/zsh",
    });

    const first = await openTerminalWithId(harness, "term-first");
    first.emitData("first output\n");
    first.emitExit(0);
    const second = await openTerminalWithId(harness, "term-second");
    second.emitData("second output\n");
    second.emitExit(0);

    await attachTerminal(harness, {
      requestId: "attach-first",
      terminalId: "term-first",
    });
    await attachTerminal(harness, {
      requestId: "attach-second",
      terminalId: "term-second",
    });

    expect(harness.messages).toContainEqual(
      terminalNotFoundError({
        requestId: "attach-first",
        terminalId: "term-first",
      }),
    );
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-second",
      terminalId: "term-second",
      chunks: [textChunk("second output\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });
  });

  it("evicts the oldest retained terminal past the retained byte cap", async () => {
    const harness = createHarnessWithOptions({
      maxExitedScrollbackBytes: 8,
      onSendMessage: () => undefined,
      resolveShell: async () => "/bin/zsh",
    });

    const first = await openTerminalWithId(harness, "term-first");
    first.emitData("first output\n");
    first.emitExit(0);
    await attachTerminal(harness, {
      requestId: "attach-only-retained",
      terminalId: "term-first",
    });
    const second = await openTerminalWithId(harness, "term-second");
    second.emitData("second output\n");
    second.emitExit(0);
    await attachTerminal(harness, {
      requestId: "attach-evicted",
      terminalId: "term-first",
    });
    await attachTerminal(harness, {
      requestId: "attach-newest",
      terminalId: "term-second",
    });

    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-only-retained",
      terminalId: "term-first",
      chunks: [textChunk("first output\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });
    expect(harness.messages).toContainEqual(
      terminalNotFoundError({
        requestId: "attach-evicted",
        terminalId: "term-first",
      }),
    );
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-newest",
      terminalId: "term-second",
      chunks: [textChunk("second output\n", 0)],
      replayStartSeq: 0,
      nextSeq: 1,
    });
  });

  it("clears retained scrollback and its timers on dispose", async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    const pty = await openTerminal(harness);

    pty.emitData("build failed\n");
    pty.emitExit(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    harness.manager.dispose();
    await attachTerminal(harness, {
      requestId: "attach-disposed",
      terminalId: "term-1",
    });

    expect(vi.getTimerCount()).toBe(0);
    expect(harness.messages).toContainEqual(
      terminalNotFoundError({
        requestId: "attach-disposed",
        terminalId: "term-1",
      }),
    );
  });

  it("pins retained exited terminals past expiry and unretained eviction caps without starving unretained terminals", async () => {
    vi.useFakeTimers();

    try {
      const harness = createHarnessWithOptions({
        exitedRetentionMs: 60_000,
        maxExitedTerminals: 1,
        maxExitedScrollbackBytes: 8,
        onSendMessage: () => undefined,
        resolveShell: async () => "/bin/zsh",
      });

      harness.manager.setRetainedTerminals(["term-retained"]);
      const retained = await openTerminalWithId(harness, "term-retained");
      retained.emitData("retained output\n");
      retained.emitExit(0);

      const first = await openTerminalWithId(harness, "term-first");
      first.emitData("first\n");
      first.emitExit(0);
      const second = await openTerminalWithId(harness, "term-second");
      second.emitData("second\n");
      second.emitExit(0);

      await vi.advanceTimersByTimeAsync(120_000);

      await attachTerminal(harness, {
        requestId: "attach-retained",
        terminalId: "term-retained",
      });
      await attachTerminal(harness, {
        requestId: "attach-first",
        terminalId: "term-first",
      });
      await attachTerminal(harness, {
        requestId: "attach-second",
        terminalId: "term-second",
      });

      expect(harness.messages).toContainEqual({
        type: "terminal.replay",
        requestId: "attach-retained",
        terminalId: "term-retained",
        chunks: [textChunk("retained output\n", 0)],
        replayStartSeq: 0,
        nextSeq: 1,
      });
      expect(harness.messages).toContainEqual(
        terminalNotFoundError({
          requestId: "attach-first",
          terminalId: "term-first",
        }),
      );
      expect(harness.messages).toContainEqual(
        terminalNotFoundError({
          requestId: "attach-second",
          terminalId: "term-second",
        }),
      );

      harness.manager.setRetainedTerminals([]);
      await vi.advanceTimersByTimeAsync(59_000);
      await attachTerminal(harness, {
        requestId: "attach-grace",
        terminalId: "term-retained",
      });
      expect(harness.messages).toContainEqual({
        type: "terminal.replay",
        requestId: "attach-grace",
        terminalId: "term-retained",
        chunks: [textChunk("retained output\n", 0)],
        replayStartSeq: 0,
        nextSeq: 1,
      });

      await vi.advanceTimersByTimeAsync(1_000);
      await attachTerminal(harness, {
        requestId: "attach-after-unretain",
        terminalId: "term-retained",
      });
      expect(harness.messages).toContainEqual(
        terminalNotFoundError({
          requestId: "attach-after-unretain",
          terminalId: "term-retained",
        }),
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels expiry when retaining an already-exited terminal and clears retained IDs on dispose", async () => {
    vi.useFakeTimers();

    try {
      const harness = createHarnessWithOptions({
        exitedRetentionMs: 60_000,
        onSendMessage: () => undefined,
        resolveShell: async () => "/bin/zsh",
      });

      const pty = await openTerminalWithId(harness, "term-late-retain");
      pty.emitData("done\n");
      pty.emitExit(0);
      expect(vi.getTimerCount()).toBe(1);

      harness.manager.setRetainedTerminals(["term-late-retain"]);
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(120_000);
      await attachTerminal(harness, {
        requestId: "attach-late-retained",
        terminalId: "term-late-retain",
      });
      expect(harness.messages).toContainEqual({
        type: "terminal.replay",
        requestId: "attach-late-retained",
        terminalId: "term-late-retain",
        chunks: [textChunk("done\n", 0)],
        replayStartSeq: 0,
        nextSeq: 1,
      });

      harness.manager.dispose();

      const afterDispose = await openTerminalWithId(
        harness,
        "term-late-retain",
      );

      afterDispose.emitData("again\n");
      afterDispose.emitExit(0);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers primary device attribute queries without replaying them", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await streamTerminalOutput(harness.manager);

    pty.emitData("before\u001b[0cbetween\u001b[cafter");
    await harness.manager.handleMessage({
      type: "terminal.attach",
      requestId: "attach-da1",
      terminalId: "term-1",
      sinceSeq: 0,
      tailBytes: 4 * 1024 * 1024,
    });

    expect(pty.writeCalls).toEqual(["\u001b[?1;2c\u001b[?1;2c"]);
    expect(collectTerminalOutput(harness.messages)).toBe("beforebetweenafter");
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-da1",
      terminalId: "term-1",
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("beforebetweenafter", "utf8").toString(
            "base64",
          ),
        },
      ],
      replayStartSeq: 0,
      nextSeq: 1,
    });
  });

  it("answers primary device attribute queries split across output chunks", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    for (const chunk of ["\u001b", "[", "0", "c", "\u001b[", "c"]) {
      pty.emitData(chunk);
    }

    await harness.manager.handleMessage({
      type: "terminal.attach",
      requestId: "attach-split-da1",
      terminalId: "term-1",
      sinceSeq: 0,
      tailBytes: 4 * 1024 * 1024,
    });

    expect(pty.writeCalls).toEqual(["\u001b[?1;2c", "\u001b[?1;2c"]);
    expect(collectTerminalOutput(harness.messages)).toBe("");
    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-split-da1",
      terminalId: "term-1",
      chunks: [],
      replayStartSeq: 0,
      nextSeq: 0,
    });
  });

  it("bounds device attribute replies for one flooded output chunk", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    pty.emitData("\u001b[c".repeat(5_000));

    expect(pty.writeCalls).toEqual(["\u001b[?1;2c".repeat(8)]);
    expect(collectTerminalOutput(harness.messages)).toBe("");
  });

  it("preserves near matches and incomplete device attribute queries on exit", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    await streamTerminalOutput(harness.manager);

    pty.emitData("before\u001b[1cafter\u001b[0");
    pty.emitExit(0);

    expect(pty.writeCalls).toEqual([]);
    expect(collectTerminalOutput(harness.messages)).toBe(
      "before\u001b[1cafter\u001b[0",
    );
    expect(
      harness.messages
        .filter(
          (message) =>
            message.type === "terminal.output" ||
            message.type === "terminal.exited",
        )
        .map((message) => message.type),
    ).toEqual(["terminal.output", "terminal.exited"]);
  });

  it("bounds replay to the requested tail without splitting output chunks", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    pty.emitData(`${"a".repeat(64 * 1024)}tail`);
    await harness.manager.handleMessage({
      type: "terminal.attach",
      requestId: "attach-tail",
      terminalId: "term-1",
      sinceSeq: 0,
      tailBytes: 4,
    });

    expect(harness.messages).toContainEqual({
      type: "terminal.replay",
      requestId: "attach-tail",
      terminalId: "term-1",
      chunks: [
        {
          seq: 1,
          dataBase64: Buffer.from("tail", "utf8").toString("base64"),
        },
      ],
      replayStartSeq: 1,
      nextSeq: 2,
    });
  });

  it("honors the replay cursor, including an empty suffix and an oversized final chunk", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    pty.emitData("a".repeat(64 * 1024) + "tail");

    for (const [sinceSeq, tailBytes, expected, limitChunks] of [
      [1, 100000, ["tail"], undefined],
      [0, 1, ["tail"], undefined],
      [2, 1, [], undefined],
      [0, 100000, ["tail"], 1],
      [0, 1, ["tail"], 1],
      [2, 100000, [], 1],
    ] as const) {
      await harness.manager.handleMessage({
        type: "terminal.attach",
        requestId: "read",
        terminalId: "term-1",
        sinceSeq,
        tailBytes,
        limitChunks,
      });
      expect(harness.messages.at(-1)).toMatchObject({
        type: "terminal.replay",
        nextSeq: 2,
        replayStartSeq: 2 - expected.length,
        chunks: expected.map((text) => ({
          seq: 1,
          dataBase64: Buffer.from(text).toString("base64"),
        })),
      });
    }
  });

  it("delivers an early command once, in order, at the first shell output", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    const send = (text: string) =>
      harness.manager.handleMessage({
        type: "terminal.input",
        terminalId: "term-1",
        dataBase64: Buffer.from(text).toString("base64"),
      });

    await send("echo one\r");
    await send("echo two\r");
    expect(pty.writeCalls).toEqual([]);
    pty.emitData("$ ");
    pty.emitData("one");
    await send("a");
    expect(pty.writeCalls.map(String).join("")).toBe("echo one\recho two\ra");
  });

  it("drops queued commands when a starting shell closes or is interrupted", async () => {
    for (const interrupt of [true, false]) {
      const harness = createHarness();
      const pty = await openTerminal(harness);

      const send = (text: string) =>
        harness.manager.handleMessage({
          type: "terminal.input",
          terminalId: "term-1",
          dataBase64: Buffer.from(text).toString("base64"),
        });

      await send("pwd\r");

      if (interrupt) await send("\u0003");
      else
        await harness.manager.handleMessage({
          type: "terminal.close",
          terminalId: "term-1",
          reason: "user",
        });
      pty.emitData("$ ");
      expect(pty.writeCalls.map(String)).toEqual(interrupt ? ["\u0003"] : []);
      pty.emitExit(0);
    }
  });

  it("bounds the first write wait for silent interactive shells", async () => {
    vi.useFakeTimers();

    try {
      const harness = createHarness();
      const pty = await openTerminal(harness);
      await harness.manager.handleMessage({
        type: "terminal.input",
        terminalId: "term-1",
        dataBase64: Buffer.from("pwd\r").toString("base64"),
      });
      await vi.advanceTimersByTimeAsync(3000);
      pty.emitData("$ ");
      expect(pty.writeCalls.map(String)).toEqual(["pwd\r"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes input and resizes the active PTY", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);
    pty.emitData("$ ");

    await harness.manager.handleMessage({
      type: "terminal.input",
      terminalId: "term-1",
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    await harness.manager.handleMessage({
      type: "terminal.resize",
      terminalId: "term-1",
      cols: 120,
      rows: 40,
    });
    await harness.manager.handleMessage({
      type: "terminal.resize",
      terminalId: "term-1",
      cols: 120,
      rows: 40,
    });

    expect(pty.writeCalls).toHaveLength(1);
    expect(pty.writeCalls[0]).toEqual(Buffer.from("pwd\n"));
    expect(pty.resizeCalls).toEqual([{ cols: 120, rows: 40 }]);
  });

  it("kills a terminal and emits exactly one user exit", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    await harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-1",
      reason: "user",
    });
    pty.emitExit(0);
    pty.emitExit(0);

    expect(pty.killCalls).toEqual([null]);
    expect(
      harness.messages.filter((message) => message.type === "terminal.exited"),
    ).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-1",
        exitCode: 0,
        closeReason: "user",
      },
    ]);
    await harness.runtimeManager.replaceBaseShellEnv({ TEST_BASE_ENV: "2" });
    expect(harness.runtimeManager.get("env-1")).toBeUndefined();
    expect(harness.runtime.shutdown).toHaveBeenCalledTimes(1);
  });

  it("acknowledges closing a terminal that is already gone", async () => {
    const harness = createHarness();

    await harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-missing",
      reason: "user",
    });

    expect(harness.messages).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-missing",
        exitCode: null,
        closeReason: "user",
      },
    ]);
  });

  it("force kills and cleans up a terminal when node-pty never emits exit", async () => {
    vi.useFakeTimers();

    const harness = createHarnessWithOptions({
      closeGracePeriodMs: 10,
      onSendMessage: () => undefined,
      resolveShell: async () => "/bin/zsh",
    });

    const pty = await openTerminal(harness);

    await harness.manager.handleMessage({
      type: "terminal.close",
      terminalId: "term-1",
      reason: "user",
    });
    await vi.advanceTimersByTimeAsync(10);

    expect(pty.killCalls).toEqual([null, "SIGKILL"]);
    expect(pty.disposeCount).toBe(1);
    expect(
      harness.messages.filter((message) => message.type === "terminal.exited"),
    ).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-1",
        exitCode: null,
        closeReason: "user",
      },
    ]);
    await harness.runtimeManager.replaceBaseShellEnv({ TEST_BASE_ENV: "2" });
    expect(harness.runtimeManager.get("env-1")).toBeUndefined();
  });

  it("kills all terminals on shutdown", async () => {
    const harness = createHarness();
    const pty = await openTerminal(harness);

    await harness.manager.shutdownAll();
    pty.emitExit(0);

    expect(pty.killCalls).toEqual([null]);
    expect(
      harness.messages.filter((message) => message.type === "terminal.exited"),
    ).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-1",
        exitCode: null,
        closeReason: "daemon-disconnect",
      },
    ]);
  });

  it("ignores stale output and exits from a replaced PTY", async () => {
    const harness = createHarness();
    const oldPty = await openTerminal(harness);

    await harness.manager.shutdownAll();
    await openTerminal(harness);
    const newPty = harness.adapter.spawned[1]?.pty;

    if (!newPty) {
      throw new Error("Expected replacement terminal PTY to spawn");
    }

    await streamTerminalOutput(harness.manager);
    oldPty.emitStaleData("stale-output\n");
    oldPty.emitStaleExit(7);
    newPty.emitData("current-output\n");
    await harness.manager.handleMessage({
      type: "terminal.input",
      terminalId: "term-1",
      dataBase64: Buffer.from("pwd\n", "utf8").toString("base64"),
    });
    await harness.manager.handleMessage({
      type: "terminal.attach",
      requestId: "attach-replacement",
      terminalId: "term-1",
      sinceSeq: 0,
      tailBytes: 4 * 1024 * 1024,
    });

    expect(newPty.writeCalls).toEqual([Buffer.from("pwd\n")]);
    expect(collectTerminalOutput(harness.messages)).toContain(
      "current-output\n",
    );
    expect(collectTerminalOutput(harness.messages)).not.toContain(
      "stale-output\n",
    );
    expect(
      harness.messages.filter((message) => message.type === "terminal.exited"),
    ).toEqual([
      {
        type: "terminal.exited",
        terminalId: "term-1",
        exitCode: null,
        closeReason: "daemon-disconnect",
      },
    ]);
  });

  it("runs commands in one persistent shell from the workspace cwd", async () => {
    if (process.platform === "win32") {
      return;
    }

    const workspacePath = await makeTempDir("omnyo-terminal-manager-real-");
    const targetPath = await makeTempDir("omnyo-terminal-manager-target-");
    const expectedWorkspacePath = await fs.realpath(workspacePath);
    const expectedTargetPath = await fs.realpath(targetPath);
    const messages: HostDaemonDaemonWsMessage[] = [];

    const runtimeManager = new RuntimeManager({
      createRuntime: () => createFakeRuntime(),
      provisionWorkspace: async () => createFakeWorkspace(workspacePath),
    });

    const manager = new TerminalManager({
      logger: {
        debug: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
      },
      resolveShell: async () => "/bin/sh",
      runtimeManager,
      sendMessage: (message) => {
        messages.push(message);

        return true;
      },
    });

    await manager.handleMessage({
      type: "terminal.open",
      contributedEnv: [],
      requestId: "open-real",
      terminalId: "term-real",
      threadId: "thr-real",
      target: {
        kind: "workspace",
        environmentId: "env-real",
        workspaceContext: {
          workspacePath,
        },
      },
      cols: 100,
      rows: 30,
      start: DEFAULT_TERMINAL_START,
    });
    await streamTerminalOutput(manager, "term-real");
    await manager.handleMessage({
      type: "terminal.input",
      terminalId: "term-real",
      dataBase64: Buffer.from(
        [
          'printf "__PWD1:%s\\n" "$(pwd -P)"',
          `cd ${shellQuote(targetPath)}`,
          'printf "__PWD2:%s\\n" "$(pwd -P)"',
          "",
        ].join("\n"),
        "utf8",
      ).toString("base64"),
    });

    await waitForOutputContaining({
      messages,
      text: `__PWD1:${expectedWorkspacePath}`,
    });
    await waitForOutputContaining({
      messages,
      text: `__PWD2:${expectedTargetPath}`,
    });
    await manager.shutdownAll();
  }, 10_000);

  it.skipIf(process.platform === "win32")(
    "falls back to the user's login shell when SHELL is unset",
    async () => {
      const previousShell = process.env.SHELL;
      delete process.env.SHELL;

      const userInfoSpy = vi.spyOn(os, "userInfo").mockReturnValue({
        gid: 1000,
        homedir: "/home/user",
        shell: "/bin/bash",
        uid: 1000,
        username: "user",
      });

      try {
        await expect(resolveDefaultTerminalShell()).resolves.toBe("/bin/bash");
      } finally {
        userInfoSpy.mockRestore();

        if (previousShell === undefined) {
          delete process.env.SHELL;
        } else {
          process.env.SHELL = previousShell;
        }
      }
    },
  );
});

it("workspace identity admission excludes terminal opens and refuses live terminal writers", async () => {
  const harness = createHarness();

  const root = await fs.realpath(
    await makeTempDir("omnyo-terminal-admission-"),
  );

  try {
    await harness.runtimeManager.withWorkspaceIdentityAdmission(
      root,
      async () => {
        await harness.manager.handleMessage({
          type: "terminal.open",
          contributedEnv: [],
          requestId: "identity-open",
          terminalId: "term-identity",
          target: { kind: "host_path", cwd: root },
          cols: 80,
          rows: 24,
          start: DEFAULT_TERMINAL_START,
        });
        expect(harness.adapter.spawned).toHaveLength(0);
        expect(harness.messages).toContainEqual(
          expect.objectContaining({
            type: "terminal.error",
            code: "workspace_identity_busy",
          }),
        );
      },
    );
    const pty = await openTerminal(harness);
    await expect(
      harness.runtimeManager.withWorkspaceIdentityAdmission(
        root,
        async () => undefined,
      ),
    ).rejects.toThrow(/Terminal work/u);
    pty.emitExit(0);
  } finally {
    await harness.manager.shutdownAll();
    harness.manager.dispose();
  }
});
