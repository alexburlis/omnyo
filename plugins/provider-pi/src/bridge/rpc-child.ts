import type { ChildProcess } from "node:child_process";
import { PassThrough, Writable, type Readable } from "node:stream";
import {
  experimental_createStderrTailCollector,
  experimental_filterBridgeChildEnvOverrides,
  experimental_isProviderBridgeRecording,
  experimental_killPortableProcess,
  experimental_readBoundedLines,
  experimental_recordProviderChildIo,
  experimental_spawnPortableProcess,
  sanitizeInheritedChildProcessEnv,
  withoutBridgeRuntimeEnv,
  type StderrTailCollector,
} from "@omnyo/plugin-sdk/provider-bridge";

import { resolveWindowsPiProcessLaunch } from "./windows-pi-launch.js";

export const PI_BRIDGE_COMMAND_ENV = "OMNYO_PI_BRIDGE_COMMAND";

export const PI_BRIDGE_ARGS_ENV = "OMNYO_PI_BRIDGE_ARGS";

export const PI_CHANNEL_RECORDING_KEY = "omnyoChannel";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export const NO_REQUEST_TIMEOUT = 0;

const STDERR_TAIL_BYTES = 4_096;

const SIGTERM_GRACE_MS = 4_000;

const SIGKILL_ESCALATION_MS = 4_000;

export interface PiRpcChildExitInfo {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderrTail: string;
}

export interface PiRpcResponse {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface SpawnPiRpcChildArgs {
  cwd: string;
  env: NodeJS.ProcessEnv;
  args: readonly string[];
  onEvent: (event: Record<string, unknown>) => void;
  onChannelMessage: (message: Record<string, unknown>) => void;
  onExit: (info: PiRpcChildExitInfo) => void;
  recordThreadId: string | null;
  onExtensionUiRequest?: (request: Record<string, unknown>) => void;
}

export class PiRpcChildExitedError extends Error {
  constructor(info: PiRpcChildExitInfo) {
    super(
      `pi exited (code ${info.code ?? "null"}, signal ${info.signal ?? "null"})${
        info.stderrTail ? `: ${info.stderrTail.trim()}` : ""
      }`,
    );
    this.name = "PiRpcChildExitedError";
  }
}

interface PendingRequest {
  resolve: (response: PiRpcResponse) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export function resolvePiLaunch(env: NodeJS.ProcessEnv): {
  command: string;
  args: string[];
} {
  const command = env[PI_BRIDGE_COMMAND_ENV];

  if (!command) {
    return { command: "pi", args: [] };
  }

  const rawArgs = env[PI_BRIDGE_ARGS_ENV];

  if (!rawArgs) {
    return { command, args: [] };
  }

  const parsed: unknown = JSON.parse(rawArgs);

  if (
    !Array.isArray(parsed) ||
    !parsed.every((entry): entry is string => typeof entry === "string")
  ) {
    throw new Error(`${PI_BRIDGE_ARGS_ENV} must be a JSON array of strings`);
  }

  return { command, args: parsed };
}

export function resolvePiProcessLaunch(
  configEnv: NodeJS.ProcessEnv,
  childEnv: NodeJS.ProcessEnv = configEnv,
  cwd = process.cwd(),
): { command: string; args: string[] } {
  const launch = resolvePiLaunch(configEnv);

  return resolveWindowsPiProcessLaunch(launch, childEnv, cwd);
}

export function buildPiChildEnv(
  overrides: Record<string, string>,
): NodeJS.ProcessEnv {
  return {
    ...withoutBridgeRuntimeEnv(
      sanitizeInheritedChildProcessEnv({ env: process.env }),
    ),
    ...experimental_filterBridgeChildEnvOverrides(overrides),
  };
}

type PiRpcChildPhase =
  | { kind: "running" }
  | { kind: "closing-gracefully"; graceTimer: ReturnType<typeof setTimeout> }
  | { kind: "killing"; killTimer: ReturnType<typeof setTimeout> | null }
  | { kind: "exited"; info: PiRpcChildExitInfo };

function clearChildPhaseTimer(phase: PiRpcChildPhase): void {
  switch (phase.kind) {
    case "closing-gracefully":
      clearTimeout(phase.graceTimer);
      break;
    case "killing":
      if (phase.killTimer !== null) clearTimeout(phase.killTimer);
      break;
    case "running":
    case "exited":
      break;
  }
}

export class PiRpcChild {
  readonly child: ChildProcess;
  private readonly pending = new Map<string, PendingRequest>();
  private nextRequestId = 0;
  private readonly stderr: StderrTailCollector;
  private phase: PiRpcChildPhase = { kind: "running" };
  private readonly settledExit: Promise<PiRpcChildExitInfo>;
  private readonly channelWriter: Writable | null;
  private readonly channelRecorder: ChannelRecorder | null;
  private readonly stdoutLines: string[] = [];
  private stdoutDraining = false;

  constructor(private readonly args: SpawnPiRpcChildArgs) {
    let resolveSettledExit: (info: PiRpcChildExitInfo) => void = () =>
      undefined;

    this.settledExit = new Promise((resolve) => {
      resolveSettledExit = resolve;
    });
    const launch = resolvePiProcessLaunch(process.env, args.env, args.cwd);
    this.child = experimental_spawnPortableProcess({
      command: launch.command,
      args: [...launch.args, ...args.args],
      cwd: args.cwd,
      env: args.env,
      stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"],
    });
    experimental_recordProviderChildIo(this.child, {
      threadId: args.recordThreadId,
    });
    this.channelRecorder = createChannelRecorder(args.recordThreadId);
    const stdout = this.child.stdout;
    this.stderr = experimental_createStderrTailCollector(this.child.stderr, {
      maxBytes: STDERR_TAIL_BYTES,
      mirrorPrefix: `pi[${String(this.child.pid ?? "?")}]: `,
    });
    const channelIn = this.child.stdio[3] as Readable | null | undefined;
    this.channelWriter = (this.child.stdio[4] as Writable | null) ?? null;
    this.child.stdin?.on("error", () => undefined);
    this.channelWriter?.on("error", () => undefined);

    if (stdout) {
      experimental_readBoundedLines({
        input: stdout,
        onLine: (line) => this.queueStdoutLine(line),
        onOverflow: (bytes) => {
          process.stderr.write(
            `pi bridge: dropped a ${bytes}-byte stdout line\n`,
          );
        },
      });
    }

    if (channelIn) {
      experimental_readBoundedLines({
        input: channelIn,
        onLine: (line) => this.handleChannelLine(line),
        onOverflow: (bytes) => {
          process.stderr.write(
            `pi bridge: dropped a ${bytes}-byte channel line\n`,
          );
        },
      });
    }

    const settleExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.phase.kind === "exited") {
        return;
      }

      clearChildPhaseTimer(this.phase);

      const info: PiRpcChildExitInfo = {
        code,
        signal,
        stderrTail: this.stderr.formatTail(),
      };

      this.phase = { kind: "exited", info };
      resolveSettledExit(info);

      for (const [, pending] of this.pending) {
        if (pending.timer !== null) clearTimeout(pending.timer);
        pending.reject(new PiRpcChildExitedError(info));
      }

      this.pending.clear();
      args.onExit(info);
    };

    this.child.on("error", (error) => {
      this.stderr.append(error.message);
    });
    this.child.on("exit", settleExit);
    this.child.on("close", (code, signal) => settleExit(code, signal));
  }

  get exited(): boolean {
    return this.phase.kind === "exited";
  }

  waitForExit(): Promise<PiRpcChildExitInfo> {
    return this.settledExit;
  }

  request(
    command: Record<string, unknown>,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  ): Promise<PiRpcResponse> {
    if (this.phase.kind === "exited") {
      return Promise.reject(new PiRpcChildExitedError(this.phase.info));
    }

    this.nextRequestId += 1;
    const id = `rpc-${this.nextRequestId}`;

    return new Promise<PiRpcResponse>((resolve, reject) => {
      const timer =
        timeoutMs === NO_REQUEST_TIMEOUT
          ? null
          : setTimeout(() => {
              this.pending.delete(id);
              reject(
                new Error(`pi did not answer ${String(command.type)} in time`),
              );
            }, timeoutMs);

      timer?.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.writeStdin(`${JSON.stringify({ ...command, id })}\n`);
    });
  }

  async requestOk(
    command: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown> {
    const response = await this.request(command, timeoutMs);

    if (!response.success) {
      throw new Error(response.error ?? `pi rejected ${String(command.type)}`);
    }

    return response.data;
  }

  sendChannel(message: Record<string, unknown>): void {
    const writer = this.channelWriter;

    if (!writer || writer.destroyed || writer.writableEnded) {
      return;
    }

    this.channelRecorder?.toChild(message);
    writer.write(`${JSON.stringify(message)}\n`);
  }

  closeGracefully(): void {
    if (this.phase.kind !== "running") {
      return;
    }

    this.endWriters();

    const graceTimer = setTimeout(() => {
      if (this.phase.kind === "closing-gracefully") {
        this.kill();
      }
    }, SIGTERM_GRACE_MS);

    graceTimer.unref?.();
    this.phase = { kind: "closing-gracefully", graceTimer };
  }

  kill(): void {
    if (this.phase.kind === "exited") {
      return;
    }

    this.endWriters();

    if (this.phase.kind !== "killing") {
      clearChildPhaseTimer(this.phase);

      const killTimer = setTimeout(() => {
        if (this.phase.kind === "killing") {
          this.phase = { kind: "killing", killTimer: null };
          experimental_killPortableProcess(this.child, "SIGKILL");
        }
      }, SIGKILL_ESCALATION_MS);

      killTimer.unref?.();
      this.phase = { kind: "killing", killTimer };
    }

    experimental_killPortableProcess(this.child, "SIGTERM");
  }

  respondToExtensionUi(
    id: string | number,
    fields: Record<string, unknown>,
  ): void {
    this.writeStdin(
      `${JSON.stringify({ type: "extension_ui_response", id, ...fields })}\n`,
    );
  }

  private endWriters(): void {
    try {
      this.child.stdin?.end();
    } catch {}

    try {
      this.channelWriter?.end();
    } catch {}
  }

  private writeStdin(line: string): void {
    const stdin = this.child.stdin;

    if (!stdin || stdin.destroyed) {
      return;
    }

    stdin.write(line);
  }

  private queueStdoutLine(line: string): void {
    this.stdoutLines.push(line);

    if (!this.stdoutDraining) {
      this.stdoutDraining = true;
      this.drainStdoutLine();
    }
  }

  private drainStdoutLine(): void {
    const line = this.stdoutLines.shift();

    if (line === undefined) {
      this.stdoutDraining = false;

      return;
    }

    try {
      this.handleStdoutLine(line);
    } finally {
      setImmediate(() => this.drainStdoutLine());
    }
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    let parsed: unknown;

    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (typeof parsed !== "object" || parsed === null) {
      return;
    }

    const message = parsed as Record<string, unknown>;

    if (message.type === "response") {
      const id = typeof message.id === "string" ? message.id : undefined;
      const pending = id === undefined ? undefined : this.pending.get(id);

      if (pending && id !== undefined) {
        this.pending.delete(id);

        if (pending.timer !== null) clearTimeout(pending.timer);
        pending.resolve(parsed as PiRpcResponse);
      }

      return;
    }

    if (message.type === "extension_ui_request") {
      if (this.args.onExtensionUiRequest) {
        this.args.onExtensionUiRequest(message);
      } else {
        this.writeStdin(
          `${JSON.stringify({
            type: "extension_ui_response",
            id: message.id,
            cancelled: true,
          })}\n`,
        );
      }

      return;
    }

    if (typeof message.type === "string") {
      this.args.onEvent(message);
    }
  }

  private handleChannelLine(line: string): void {
    const trimmed = line.trim();

    if (!trimmed) {
      return;
    }

    try {
      const parsed: unknown = JSON.parse(trimmed);

      if (typeof parsed === "object" && parsed !== null) {
        this.channelRecorder?.fromChild(parsed);
        this.args.onChannelMessage(parsed as Record<string, unknown>);
      }
    } catch {}
  }
}

interface ChannelRecorder {
  fromChild(message: unknown): void;
  toChild(message: unknown): void;
}

function createChannelRecorder(
  threadId: string | null,
): ChannelRecorder | null {
  if (!experimental_isProviderBridgeRecording()) {
    return null;
  }

  const fromChild = new PassThrough();

  const toChild = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });

  experimental_recordProviderChildIo(
    { stdin: toChild, stdout: fromChild },
    { threadId },
  );

  const wrap = (message: unknown): string =>
    `${JSON.stringify({ [PI_CHANNEL_RECORDING_KEY]: message })}\n`;

  return {
    fromChild: (message) => {
      fromChild.push(wrap(message));
    },
    toChild: (message) => {
      toChild.write(wrap(message));
    },
  };
}
