import { experimental_defineHostEntry, type ExperimentalHostRpcContext } from "@omnyo/plugin-sdk";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { z } from "zod";
import { AudioDecodeFailure, audioDiagnostics, writeSpeechWav } from "./audio";
import { inspectEnvironment } from "./environment";
import { hostContract } from "./contract";

const loadTimeoutMs = 300_000;

const decodeTimeoutMs = 105_000;

const downloadTimeoutMs = 30 * 60_000;

const downloadDictionary = ["Omnyo"];

const replySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("ready") }),
  z.object({ kind: z.literal("transcript"), text: z.string() }),
  z.object({ kind: z.literal("error") }),
]);

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  if (!resolve || !reject) throw new Error("deferred_uninitialized");

  return { promise, resolve, reject };
}

function parseReply(line: string) {
  try {
    return replySchema.safeParse(JSON.parse(line));
  } catch {
    return null;
  }
}

function fetchModels(helper: string, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("model_download_cancelled"));

  return new Promise<void>((resolve, reject) => {
    const child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore"] });
    let lines: Interface | undefined;
    let settledFlag = false;

    const finish = (error?: Error) => {
      if (settledFlag) return;
      settledFlag = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      lines?.close();
      child.kill("SIGKILL");

      if (error) reject(error);
      else resolve();
    };

    const abort = () => finish(new Error("model_download_cancelled"));
    const timer = setTimeout(() => finish(new Error("model_download_timeout")), downloadTimeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", () => finish(new Error("model_download_failed")));
    child.once("exit", () => finish(new Error("model_download_failed")));

    if (!child.stdout || !child.stdin) {
      finish(new Error("model_download_failed"));

      return;
    }

    lines = createInterface({ input: child.stdout });
    const activeLines = lines;
    child.once("close", () => activeLines.close());
    lines.on("line", (line) => {
      const reply = parseReply(line);
      finish(
        reply?.success && reply.data.kind === "ready"
          ? undefined
          : new Error("model_download_failed"),
      );
    });
    child.stdin.on("error", () => finish(new Error("model_download_failed")));
    child.stdin.write(JSON.stringify({ dictionary: downloadDictionary, prepare: true }) + "\n");
  });
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function settled<T>(work: Promise<T>): Promise<void> {
  return work.then(
    () => undefined,
    () => undefined,
  );
}

type DecodeResult = { ok: true; text: string } | { ok: false; reason: "unready" | "decode_failed" };

type TranscribeResult = z.infer<typeof hostContract.transcribe.output>;

const unready: DecodeResult = { ok: false, reason: "unready" };

const decodeFailed: DecodeResult = { ok: false, reason: "decode_failed" };

type Target = { helper: string; dictionary: string[] };

function targetKey(target: Target): string {
  return JSON.stringify([target.helper, target.dictionary]);
}

type BootOutcome = { compileCacheMissing: boolean };

type ReadyHelper = {
  kind: "ready";
  child: ChildProcess;
  lines: Interface;
  key: string;
  dictionaryCount: number;
};

type HelperState =
  | { kind: "stopped" }
  | {
      kind: "booting";
      child: ChildProcess;
      lines: Interface;
      key: string;
      dictionaryCount: number;
      compileCacheMissing: boolean;
      timer: ReturnType<typeof setTimeout>;
      promise: Promise<BootOutcome>;
      resolve: (outcome: BootOutcome) => void;
      reject: (error: Error) => void;
    }
  | ReadyHelper
  | {
      kind: "decoding";
      child: ChildProcess;
      lines: Interface;
      key: string;
      dictionaryCount: number;
      watchdog: ReturnType<typeof setTimeout>;
      resolve: (text: string) => void;
      reject: (error: Error) => void;
      done: Promise<void>;
    }
  | { kind: "disposed" };

type DownloadState =
  | { kind: "idle" }
  | { kind: "downloading"; controller: AbortController; promise: Promise<void> }
  | { kind: "disposed" };

type Job = {
  wav: string;
  signal: AbortSignal;
  resolve: (value: DecodeResult) => void;
  reject: (error: Error) => void;
};

class Unready extends Error {}

class SpeechEngine {
  private helper: HelperState = { kind: "stopped" };
  private downloadState: DownloadState = { kind: "idle" };
  private readonly disposal = new AbortController();
  private disposePromise?: Promise<void>;
  private target?: Target;
  private readonly queue: Job[] = [];
  private draining = false;
  private running = 0;

  constructor(private readonly tempDir: string) {}

  private currentHelper(): HelperState {
    return this.helper;
  }

  status() {
    const busy = this.running > 0;
    const target = this.target;

    switch (this.helper.kind) {
      case "stopped":
      case "disposed":
        return { loaded: false, busy, pid: null, dictionaryCount: 0 };
      case "booting":
        return {
          loaded: false,
          busy,
          pid: this.helper.child.pid ?? null,
          dictionaryCount: this.helper.dictionaryCount,
        };
      case "ready":
      case "decoding":
        return {
          loaded: target !== undefined && this.helper.key === targetKey(target),
          busy,
          pid: this.helper.child.pid ?? null,
          dictionaryCount: this.helper.dictionaryCount,
        };
      default:
        return assertNever(this.helper);
    }
  }

  private downloadModels(helper: string): Promise<void> {
    switch (this.downloadState.kind) {
      case "disposed":
        return Promise.reject(new Error("local_engine_disposed"));
      case "downloading":
        return this.downloadState.promise;
      case "idle": {
        const controller = new AbortController();

        const promise = fetchModels(helper, controller.signal).finally(() => {
          if (this.downloadState.kind === "downloading" && this.downloadState.promise === promise) {
            this.downloadState = { kind: "idle" };
          }
        });

        this.downloadState = { kind: "downloading", controller, promise };

        return promise;
      }

      default:
        return assertNever(this.downloadState);
    }
  }

  async prepare(helper: string, dictionary: string[], download: boolean, signal: AbortSignal) {
    if (this.helper.kind === "disposed") throw new Error("local_engine_disposed");
    signal.throwIfAborted();

    const environment = await inspectEnvironment(helper);

    if (this.currentHelper().kind === "disposed") throw new Error("local_engine_disposed");

    if (environment.problem !== null) throw new Error("local_engine_unsupported");

    if (download && (!environment.speechModel || !environment.dictionaryModel))
      await untilAborted(this.downloadModels(helper), signal);
    else if (this.downloadState.kind === "downloading")
      await untilAborted(this.downloadState.promise, signal);

    signal.throwIfAborted();

    if (this.currentHelper().kind === "disposed") throw new Error("local_engine_disposed");
    this.target = { helper, dictionary };
    const started = performance.now();
    const { outcome } = await untilAborted(this.ensureLoaded(), signal);

    return {
      coldStartMs: outcome === null ? null : Math.round(performance.now() - started),
      compileCacheMissing: outcome === null ? null : outcome.compileCacheMissing,
    };
  }

  transcribe(audio: string, signal: AbortSignal): Promise<TranscribeResult> {
    signal.throwIfAborted();

    return untilAborted(this.run(audio, signal), signal);
  }

  dispose(): Promise<void> {
    this.disposePromise ??= this.shutdown();

    return this.disposePromise;
  }

  private async shutdown(): Promise<void> {
    this.disposal.abort(new Error("local_engine_disposed"));

    for (const job of this.queue.splice(0)) job.reject(new Error("local_engine_disposed"));

    const waits: Promise<void>[] = [];
    const activeDownload = this.downloadState;
    this.downloadState = { kind: "disposed" };

    switch (activeDownload.kind) {
      case "idle":
      case "disposed":
        break;
      case "downloading":
        activeDownload.controller.abort(new Error("local_engine_disposed"));
        waits.push(settled(activeDownload.promise));
        break;
      default:
        assertNever(activeDownload);
    }

    const activeHelper = this.helper;
    this.helper = { kind: "disposed" };

    switch (activeHelper.kind) {
      case "stopped":
      case "disposed":
        break;
      case "booting": {
        const closed = new Promise<void>((resolve) =>
          activeHelper.child.once("close", () => resolve()),
        );

        clearTimeout(activeHelper.timer);
        activeHelper.lines.close();
        activeHelper.reject(new Error("local_engine_disposed"));
        activeHelper.child.kill("SIGKILL");
        waits.push(closed);
        break;
      }

      case "ready": {
        const closed = new Promise<void>((resolve) =>
          activeHelper.child.once("close", () => resolve()),
        );

        activeHelper.lines.close();
        activeHelper.child.kill("SIGKILL");
        waits.push(closed);
        break;
      }

      case "decoding": {
        const closed = new Promise<void>((resolve) =>
          activeHelper.child.once("close", () => resolve()),
        );

        clearTimeout(activeHelper.watchdog);
        activeHelper.lines.close();
        activeHelper.reject(new Error("local_engine_disposed"));
        activeHelper.child.kill("SIGKILL");
        waits.push(closed);
        break;
      }

      default:
        assertNever(activeHelper);
    }

    await Promise.all(waits);
  }

  private async ensureLoaded(): Promise<{ outcome: BootOutcome | null; ready: ReadyHelper }> {
    for (;;) {
      const state = this.currentHelper();

      if (state.kind === "disposed") throw new Error("local_engine_disposed");

      const target = this.target;

      if (target === undefined) throw new Unready();
      const key = targetKey(target);

      switch (state.kind) {
        case "booting": {
          if (state.key === key) {
            const outcome = await state.promise;
            const next = this.currentHelper();

            if (next.kind === "ready" && next.key === key) {
              return { outcome, ready: next };
            }

            continue;
          }

          await settled(state.promise);
          continue;
        }

        case "ready": {
          if (state.key === key) {
            return { outcome: null, ready: state };
          }

          this.failChild(state.child, new Error("local_engine_replaced"));
          continue;
        }

        case "decoding": {
          await state.done;
          continue;
        }

        case "stopped": {
          const outcome = await this.spawnHelper(target, key);
          const next = this.currentHelper();

          if (next.kind === "ready" && next.key === key) {
            return { outcome, ready: next };
          }

          continue;
        }

        default:
          return assertNever(state);
      }
    }
  }

  private spawnHelper(target: Target, key: string): Promise<BootOutcome> {
    const compileCacheMissing = !existsSync(
      join(homedir(), "Library", "Caches", basename(target.helper)),
    );

    const child = spawn(target.helper, [], { stdio: ["pipe", "pipe", "ignore"] });

    if (!child.stdout || !child.stdin) {
      child.kill("SIGKILL");

      return Promise.reject(new Error("local_engine_unavailable"));
    }

    const lines = createInterface({ input: child.stdout });
    const { promise, resolve, reject } = deferred<BootOutcome>();

    const timer = setTimeout(
      () => this.failChild(child, new Error("local_engine_timeout")),
      loadTimeoutMs,
    );

    this.helper = {
      kind: "booting",
      child,
      lines,
      key,
      dictionaryCount: target.dictionary.length,
      compileCacheMissing,
      timer,
      promise,
      resolve,
      reject,
    };

    const unavailable = () => this.failChild(child, new Error("local_engine_unavailable"));
    child.once("error", unavailable);
    child.once("exit", unavailable);
    child.once("close", () => lines.close());
    lines.on("line", (line) => this.receive(child, line));
    child.stdin.on("error", unavailable);
    child.stdin.write(JSON.stringify({ dictionary: target.dictionary, prepare: false }) + "\n");

    return promise;
  }

  private receive(child: ChildProcess, line: string): void {
    const state = this.helper;

    if (state.kind === "stopped" || state.kind === "disposed" || state.child !== child) return;

    const parsed = parseReply(line);

    if (!parsed?.success) {
      this.failChild(child, new Error("local_engine_protocol"));

      return;
    }

    const message = parsed.data;

    switch (state.kind) {
      case "booting": {
        if (message.kind !== "ready") {
          this.failChild(child, new Error("local_engine_unavailable"));

          return;
        }

        clearTimeout(state.timer);
        this.helper = {
          kind: "ready",
          child: state.child,
          lines: state.lines,
          key: state.key,
          dictionaryCount: state.dictionaryCount,
        };
        state.resolve({ compileCacheMissing: state.compileCacheMissing });

        return;
      }

      case "ready": {
        this.failChild(child, new Error("local_engine_protocol"));

        return;
      }

      case "decoding": {
        if (message.kind === "ready") {
          this.failChild(child, new Error("local_engine_protocol"));

          return;
        }

        clearTimeout(state.watchdog);
        this.helper = {
          kind: "ready",
          child: state.child,
          lines: state.lines,
          key: state.key,
          dictionaryCount: state.dictionaryCount,
        };

        if (message.kind === "transcript") state.resolve(message.text);
        else state.reject(new Error("decode_failed"));

        return;
      }

      default:
        assertNever(state);
    }
  }

  private failChild(child: ChildProcess, error: Error): void {
    const state = this.helper;

    switch (state.kind) {
      case "stopped":
      case "disposed":
        return;
      case "booting": {
        if (state.child !== child) return;
        this.helper = { kind: "stopped" };
        clearTimeout(state.timer);
        state.lines.close();
        state.reject(error);
        child.kill("SIGKILL");

        return;
      }

      case "ready": {
        if (state.child !== child) return;
        this.helper = { kind: "stopped" };
        state.lines.close();
        child.kill("SIGKILL");

        return;
      }

      case "decoding": {
        if (state.child !== child) return;
        this.helper = { kind: "stopped" };
        clearTimeout(state.watchdog);
        state.lines.close();
        state.reject(error);
        child.kill("SIGKILL");

        return;
      }

      default:
        assertNever(state);
    }
  }

  private async run(audio: string, signal: AbortSignal): Promise<TranscribeResult> {
    let temporary: string | undefined;
    const bytes = Buffer.from(audio, "base64");
    let diagnostics = audioDiagnostics(bytes.length);
    const workSignal = AbortSignal.any([signal, this.disposal.signal]);
    this.running += 1;

    try {
      temporary = await mkdtemp(join(this.tempDir, "audio-"));
      const input = join(temporary, "recording");
      const wav = join(temporary, "recording.wav");
      await writeFile(input, bytes, { mode: 0o600 });
      diagnostics = await writeSpeechWav(input, wav, workSignal);

      const result = await new Promise<DecodeResult>((resolve, reject) => {
        if (this.currentHelper().kind === "disposed") {
          reject(new Error("local_engine_disposed"));

          return;
        }

        this.queue.push({ wav, signal, resolve, reject });
        void this.drain();
      });

      return { ...result, audio: diagnostics };
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof AudioDecodeFailure ? "audio_decode_failed" : "decode_failed",
        audio: error instanceof AudioDecodeFailure ? error.audio : diagnostics,
      };
    } finally {
      if (temporary) await rm(temporary, { recursive: true, force: true });
      this.running -= 1;
    }
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;

    try {
      for (let job = this.queue.shift(); job; job = this.queue.shift()) {
        if (job.signal.aborted) job.resolve(decodeFailed);
        else if (this.currentHelper().kind === "disposed")
          job.reject(new Error("local_engine_disposed"));
        else job.resolve(await this.decode(job));
      }
    } finally {
      this.draining = false;
    }
  }

  private async decode(job: Job): Promise<DecodeResult> {
    let loaded: { outcome: BootOutcome | null; ready: ReadyHelper };

    try {
      loaded = await this.ensureLoaded();
    } catch (error) {
      return error instanceof Unready ? unready : decodeFailed;
    }

    const { ready } = loaded;
    const stdin = ready.child.stdin;

    if (job.signal.aborted || this.currentHelper() !== ready || !stdin) return decodeFailed;

    const { promise: reply, resolve, reject } = deferred<string>();
    const done = settled(reply);

    const watchdog = setTimeout(
      () => this.failChild(ready.child, new Error("decode_timeout")),
      decodeTimeoutMs,
    );

    this.helper = {
      kind: "decoding",
      child: ready.child,
      lines: ready.lines,
      key: ready.key,
      dictionaryCount: ready.dictionaryCount,
      watchdog,
      resolve,
      reject,
      done,
    };
    stdin.write(JSON.stringify({ wav: job.wav }) + "\n");

    try {
      return { ok: true, text: await reply };
    } catch {
      return decodeFailed;
    }
  }
}

let engine: SpeechEngine | undefined;

function getEngine(context: ExperimentalHostRpcContext): SpeechEngine {
  if (!engine) {
    engine = new SpeechEngine(context.experimental_paths.tempDir);
    context.lifecycle.signal.addEventListener(
      "abort",
      () => {
        void engine?.dispose();
      },
      { once: true },
    );
  }

  return engine;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    prepare: async ({ helper, dictionary, download }, context) => {
      const local = getEngine(context);
      const outcome = await local.prepare(helper, dictionary, download, context.signal);

      return { ...local.status(), ...outcome };
    },
    status: (_input, context) => getEngine(context).status(),
    transcribe: ({ audio }, context) => getEngine(context).transcribe(audio, context.signal),
  },
  dispose: async () => {
    await engine?.dispose();
  },
});
