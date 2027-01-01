import { randomUUID } from "node:crypto";
import { mkdtemp, rmdir } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { createSourceWorker } from "@omnyo/process-utils";
import { previewDigest } from "@omnyo/host-daemon-contract/preview-javascript";
import { resolveSiblingEntryPath } from "../lib/managed-child-ipc.js";

const MAX_BUILD_BYTES = 16 * 1024 * 1024;

export interface PreparedAsset {
  plan?: string;
  brotliBase64?: string;
}

function analyze(
  payload: Buffer,
  previous: ReadonlyMap<string, PreparedAsset>,
) {
  const entry = resolveSiblingEntryPath(import.meta.url, [
    "./omnyo-preview-analysis-worker.mjs",
    "./preview-analysis-worker.js",
    "./preview-analysis-worker.ts",
  ]);

  const options = {
    env: {},
    workerData: { payload, previous },
    resourceLimits: { maxOldGenerationSizeMb: 192 },
  };

  return entry.endsWith(".ts")
    ? createSourceWorker(pathToFileURL(entry), options)
    : new Worker(entry, { ...options, execArgv: [] });
}

// SAFETY: Accept source bytes only. No workspace paths, JS evaluation or project-supplied edits. Keep the results inside this preview run.
export async function createPlaygroundAnalysis() {
  const directory =
    process.platform === "win32"
      ? null
      : await mkdtemp(join(tmpdir(), "omnyo-js-"));

  const pipe =
    directory === null
      ? "\\\\.\\pipe\\omnyo-js-" + randomUUID()
      : join(directory, "build");

  let plans = new Map<string, PreparedAsset>();
  let active: Socket | undefined;
  let closed = false;

  const server = createServer({ allowHalfOpen: true }, (client) => {
    client.on("error", () => client.destroy());

    if (active || closed) {
      client.destroy();

      return;
    }

    active = client;
    let size = 0;
    let worker: Worker | undefined;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => client.destroy(), 10_000);
    client.once("close", () => {
      clearTimeout(timer);
      active = undefined;
      void worker?.terminate();
    });
    client.on("data", (chunk: Buffer) => {
      size += chunk.length;

      if (size > MAX_BUILD_BYTES) client.destroy();
      else chunks.push(chunk);
    });
    client.once("end", () => {
      if (client.destroyed || closed || !size || size > MAX_BUILD_BYTES) {
        client.destroy();

        return;
      }

      try {
        worker = analyze(Buffer.concat(chunks), plans);
        worker.on("error", () => client.destroy());
        worker.once("message", (result: Map<string, PreparedAsset>) => {
          if (closed || client.destroyed) return;
          plans = result;
          client.end("ok");
        });
        worker.once("exit", () => {
          if (!client.writableEnded) client.destroy();
        });
      } catch {
        client.destroy();
      }
    });
  });

  const cleanup = () => {
    if (directory !== null) void rmdir(directory).catch(() => {});
  };

  server.once("close", cleanup);

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(pipe, () => resolve());
    });
  } catch (error) {
    server.close();
    throw error;
  }

  server.on("error", () => server.close());

  return {
    pipe,
    lookup(bytes: Buffer, kind: "js" | "css" = "js") {
      return plans.size
        ? plans.get(kind + ":" + previewDigest(bytes))
        : undefined;
    },
    close() {
      if (closed) return;
      closed = true;
      plans.clear();
      active?.destroy();
      server.close();
    },
  };
}

export type PlaygroundAnalysis = Awaited<
  ReturnType<typeof createPlaygroundAnalysis>
>;
