import type { ChildProcess } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import {
  experimental_killPortableProcess,
  experimental_spawnPortableProcess,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";

const DEFAULT_MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

type JsonValue = z.output<z.ZodJSONSchema>;

const transportMessageSchema = z.object({
  id: z.union([z.number().int(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.json().optional(),
  result: z.json().optional(),
  error: z
    .object({ code: z.number().int(), message: z.string().optional() })
    .optional(),
});

export interface CodexAppServerNotification {
  method: string;
  params: JsonValue;
}

interface PendingRequest {
  resolve: (value: JsonValue) => void;
  reject: (error: Error) => void;
}

export interface CodexAppServerStartOptions {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  clientName: string;
  clientVersion?: string;
  maxMessageBytes?: number;
  serverRequestErrorMessage?: string;
  cancelMessage?: string;
}

export function isolatedEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      /^(PATH|SystemRoot|SYSTEMROOT|WINDIR|PATHEXT|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/u.test(
        name,
      ),
    ),
  );
}

type CodexTransportState =
  | { kind: "running" }
  | { kind: "closing"; promise: Promise<void>; error: Error | null }
  | { kind: "exited"; error: Error | null };

export class CodexAppServerTransport {
  private readonly pending = new Map<number, PendingRequest>();
  private readonly listeners = new Set<
    (notification: CodexAppServerNotification) => void
  >();
  private readonly exited: Promise<void>;
  private readonly abort: () => void;
  private readonly maxMessageBytes: number;
  private readonly serverRequestErrorMessage: string;
  private sequence = 0;
  private buffer = "";
  private state: CodexTransportState = { kind: "running" };
  private didExit = false;

  private constructor(
    private readonly child: ChildProcess,
    private readonly signal: AbortSignal,
    private readonly input: Writable,
    output: Readable,
    options: {
      maxMessageBytes: number;
      serverRequestErrorMessage: string;
      cancelMessage: string;
    },
  ) {
    this.maxMessageBytes = options.maxMessageBytes;
    this.serverRequestErrorMessage = options.serverRequestErrorMessage;

    this.exited = new Promise((resolve) => {
      child.once("close", () => {
        this.didExit = true;

        if (this.state.kind === "running") {
          this.fail(new Error("Native Codex exited before request completed"));
        }

        if (this.state.kind === "closing") {
          this.state = { kind: "exited", error: this.state.error };
        }

        resolve();
      });
    });

    child.once("error", () =>
      this.fail(new Error("Native Codex could not start")),
    );
    input.on("error", () =>
      this.fail(new Error("Native Codex connection closed")),
    );
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => this.receive(chunk));

    this.abort = () => this.fail(new Error(options.cancelMessage));
    signal.addEventListener("abort", this.abort, { once: true });

    if (signal.aborted) this.abort();
  }

  static async start(
    options: CodexAppServerStartOptions,
  ): Promise<CodexAppServerTransport> {
    const cancelMessage =
      options.cancelMessage ?? "Native Codex request canceled";

    if (options.signal.aborted) throw new Error(cancelMessage);

    const child = experimental_spawnPortableProcess({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "ignore"],
    });

    if (child.stdin === null || child.stdout === null) {
      experimental_killPortableProcess(child, "SIGKILL");
      throw new Error("Native Codex did not attach its input and output");
    }

    const transport = new CodexAppServerTransport(
      child,
      options.signal,
      child.stdin,
      child.stdout,
      {
        maxMessageBytes: options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
        serverRequestErrorMessage:
          options.serverRequestErrorMessage ??
          "Native Codex client cannot approve or execute tools",
        cancelMessage,
      },
    );

    try {
      await transport.request(
        "initialize",
        {
          clientInfo: {
            name: options.clientName,
            version: options.clientVersion ?? "0.1.0",
          },
          capabilities: { experimentalApi: true },
        },
        z.json(),
      );
      transport.write({ method: "initialized", params: {} });

      return transport;
    } catch (error) {
      await transport.close();
      throw error;
    }
  }

  request<Schema extends z.ZodType>(
    method: string,
    params: JsonValue,
    schema: Schema,
  ): Promise<z.output<Schema>> {
    if (this.state.kind !== "running") {
      return Promise.reject(
        this.state.error ?? new Error("Native Codex session closed"),
      );
    }

    const id = ++this.sequence;

    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => {
          const result = schema.safeParse(value);

          if (!result.success) {
            const error = new Error("Native Codex returned an invalid message");
            reject(error);
            this.fail(error);

            return;
          }

          resolve(result.data);
        },
        reject,
      });
      this.write({ id, method, params });
    });
  }

  onNotification(
    listener: (notification: CodexAppServerNotification) => void,
  ): () => void {
    if (this.state.kind === "running") this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  close(): Promise<void> {
    return this.closeWithError(null);
  }

  private closeWithError(failureError: Error | null): Promise<void> {
    if (this.state.kind === "closing") return this.state.promise;

    if (this.state.kind === "exited") return Promise.resolve();

    this.signal.removeEventListener("abort", this.abort);
    this.listeners.clear();
    const error = failureError ?? new Error("Native Codex session closed");

    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();

    if (this.didExit) {
      this.state = { kind: "exited", error: failureError };

      return Promise.resolve();
    }

    const promise = this.stop();
    this.state = { kind: "closing", promise, error: failureError };

    return promise;
  }

  private async stop(): Promise<void> {
    if (this.didExit) return;
    this.input.end();

    const terminate = setTimeout(() => {
      if (!this.didExit)
        experimental_killPortableProcess(this.child, "SIGTERM");
    }, 1000);

    const kill = setTimeout(() => {
      if (!this.didExit)
        experimental_killPortableProcess(this.child, "SIGKILL");
    }, 2000);

    try {
      await this.exited;
    } finally {
      clearTimeout(terminate);
      clearTimeout(kill);
      this.buffer = "";
    }
  }

  private write(message: JsonValue): void {
    if (this.state.kind !== "running") return;
    const line = JSON.stringify(message);

    if (Buffer.byteLength(line, "utf8") > this.maxMessageBytes) {
      this.fail(new Error("Native Codex returned an invalid message"));

      return;
    }

    try {
      this.input.write(`${line}\n`);
    } catch {
      this.fail(new Error("Native Codex connection closed"));
    }
  }

  private receive(chunk: string): void {
    if (this.state.kind !== "running") return;
    this.buffer += chunk;

    if (Buffer.byteLength(this.buffer, "utf8") > this.maxMessageBytes) {
      this.fail(new Error("Native Codex returned an invalid message"));

      return;
    }

    let newline = this.buffer.indexOf("\n");

    while (newline !== -1) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);

      if (line.trim() !== "") this.dispatch(line);

      if (this.state.kind !== "running") return;
      newline = this.buffer.indexOf("\n");
    }
  }

  private dispatch(line: string): void {
    let message: z.output<typeof transportMessageSchema>;

    try {
      message = transportMessageSchema.parse(JSON.parse(line));
    } catch {
      this.fail(new Error("Native Codex returned an invalid message"));

      return;
    }

    if (message.method !== undefined) {
      if (message.id !== undefined) {
        this.write({
          id: message.id,
          error: {
            code: -32000,
            message: this.serverRequestErrorMessage,
          },
        });

        return;
      }

      const notification = {
        method: message.method,
        params: message.params ?? null,
      };

      for (const listener of this.listeners) {
        try {
          listener(notification);
        } catch {
          this.fail(new Error("Native Codex notification handler failed"));

          return;
        }
      }

      return;
    }

    if (message.id === undefined) {
      this.fail(new Error("Native Codex returned an invalid message"));

      return;
    }

    const id = z.number().int().safeParse(message.id);

    if (!id.success) return;
    const pending = this.pending.get(id.data);

    if (pending === undefined) return;
    this.pending.delete(id.data);

    if (message.error !== undefined) {
      pending.reject(
        new Error(`Native Codex request failed (${message.error.code})`),
      );
    } else if (message.result !== undefined) {
      pending.resolve(message.result);
    } else {
      const error = new Error("Native Codex returned an invalid message");
      pending.reject(error);
      this.fail(error);
    }
  }

  private fail(error: Error): void {
    void this.closeWithError(error);
  }
}
