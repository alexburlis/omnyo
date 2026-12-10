#!/usr/bin/env node
import { constants as fsConstants, existsSync, realpathSync } from "node:fs";
import { copyFile, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
  atomicWriteFile,
  mapLimit,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "./lib/build-cache.mjs";
import { compressAssetBuffers } from "./lib/precompress-worker.mjs";

const DEFAULT_DIST_DIR = "apps/app/dist";

const MIN_COMPRESS_BYTES = 1024;

const DEFAULT_BROTLI_QUALITY = 9;

const DEFAULT_GZIP_LEVEL = 6;

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".css",
  ".html",
  ".js",
  ".json",
  ".mjs",
  ".svg",
  ".txt",
  ".wasm",
  ".webmanifest",
  ".xml",
]);

function usage() {
  console.error("Usage: node scripts/precompress-app-dist.mjs [dist-dir]");
}

function resolveIntOption(raw, fallback, min, max) {
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);

  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }

  return parsed;
}

async function walkFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });

  const nestedFiles = await Promise.all(
    entries.map((entry) => {
      const filePath = join(dir, entry.name);

      return entry.isDirectory() ? walkFiles(filePath) : [filePath];
    }),
  );

  return nestedFiles.flat();
}

function shouldPrecompress(filePath) {
  if (filePath.endsWith(".br") || filePath.endsWith(".gz")) {
    return false;
  }

  return COMPRESSIBLE_EXTENSIONS.has(extname(filePath));
}

async function tryCopyCachedVariant(cachedPath, skipPath, outputPath) {
  try {
    await copyFile(cachedPath, outputPath, fsConstants.COPYFILE_FICLONE);

    return { hit: true, wrote: true };
  } catch (error) {
    if (error && error.code === "ENOENT") {
      try {
        await stat(skipPath);

        return { hit: true, wrote: false };
      } catch {
        return { hit: false, wrote: false };
      }
    }

    throw error;
  }
}

function runWorkerBatch(workerUrl, payload) {
  return new Promise((resolvePromise, rejectPromise) => {
    const worker = new Worker(workerUrl);

    worker.once("message", (message) => {
      worker.terminate().catch(() => undefined);

      if (message.ok) {
        resolvePromise({
          brotliFiles: message.brotliFiles,
          gzipFiles: message.gzipFiles,
        });
      } else {
        rejectPromise(new Error(message.error));
      }
    });

    worker.once("error", (error) => {
      worker.terminate().catch(() => undefined);
      rejectPromise(error);
    });

    worker.postMessage(payload);
  });
}

export async function precompressDirectory(args) {
  const distDir = resolve(args.distDir);

  const brotliQuality = resolveIntOption(
    args.brotliQuality !== undefined
      ? String(args.brotliQuality)
      : process.env.OMNYO_PRECOMPRESS_BROTLI_QUALITY,
    DEFAULT_BROTLI_QUALITY,
    0,
    11,
  );

  const gzipLevel = resolveIntOption(
    args.gzipLevel !== undefined
      ? String(args.gzipLevel)
      : process.env.OMNYO_PRECOMPRESS_GZIP_LEVEL,
    DEFAULT_GZIP_LEVEL,
    1,
    9,
  );

  const cacheEnabled = process.env.OMNYO_PRECOMPRESS_CACHE !== "0";

  const cacheDir = cacheEnabled
    ? (args.cacheDir ??
      resolveGitCommonCacheDir(distDir, "precompress-v1", null))
    : null;

  const inMemoryMap = new Map();

  if (args.inMemoryFiles) {
    for (const file of args.inMemoryFiles) {
      inMemoryMap.set(resolve(distDir, file.relativePath), file.content);
    }
  }

  const allFiles = await walkFiles(distDir);

  const candidateEntries = (
    await mapLimit(
      allFiles.filter((filePath) => shouldPrecompress(filePath)),
      64,
      async (filePath) => {
        const memBody = inMemoryMap.get(filePath);

        if (memBody !== undefined) {
          return memBody.length >= MIN_COMPRESS_BYTES
            ? { filePath, size: memBody.length, body: memBody }
            : null;
        }

        const fileStat = await stat(filePath);

        if (fileStat.isFile() && fileStat.size >= MIN_COMPRESS_BYTES) {
          return { filePath, size: fileStat.size, body: undefined };
        }

        return null;
      },
    )
  ).filter((entry) => entry !== null);

  let brotliFiles = 0;
  let gzipFiles = 0;

  const misses = [];

  await mapLimit(candidateEntries, 32, async (entry) => {
    const body = entry.body ?? (await readFile(entry.filePath));
    const modeTag = extname(entry.filePath) === ".wasm" ? "g" : "t";

    const cacheKey =
      cacheDir === null
        ? null
        : `${sha256Hex(body)}_b${brotliQuality}_g${gzipLevel}_${modeTag}`;

    if (cacheDir !== null && cacheKey !== null) {
      const prefixDir = join(cacheDir, cacheKey.slice(0, 2));

      const [brCheck, gzCheck] = await Promise.all([
        tryCopyCachedVariant(
          join(prefixDir, `${cacheKey}.br`),
          join(prefixDir, `${cacheKey}.br.skip`),
          `${entry.filePath}.br`,
        ),
        tryCopyCachedVariant(
          join(prefixDir, `${cacheKey}.gz`),
          join(prefixDir, `${cacheKey}.gz.skip`),
          `${entry.filePath}.gz`,
        ),
      ]);

      if (brCheck.hit && gzCheck.hit) {
        if (brCheck.wrote) brotliFiles += 1;

        if (gzCheck.wrote) gzipFiles += 1;

        return;
      }
    }

    misses.push({
      filePath: entry.filePath,
      size: body.length,
      body,
      cacheKey,
    });
  });

  if (misses.length >= 1 && misses.length <= 4) {
    await mapLimit(misses, 4, async (job) => {
      const { brotli, gzip: gzipped } = await compressAssetBuffers({
        body: job.body,
        filePath: job.filePath,
        brotliQuality,
        gzipLevel,
      });

      const writes = [];

      if (brotli !== null) {
        brotliFiles += 1;
        writes.push(writeFile(`${job.filePath}.br`, brotli));
      }

      if (gzipped !== null) {
        gzipFiles += 1;
        writes.push(writeFile(`${job.filePath}.gz`, gzipped));
      }

      if (cacheDir !== null && job.cacheKey !== null) {
        const prefixDir = join(cacheDir, job.cacheKey.slice(0, 2));
        writes.push(
          atomicWriteFile(
            join(
              prefixDir,
              brotli !== null
                ? `${job.cacheKey}.br`
                : `${job.cacheKey}.br.skip`,
            ),
            brotli ?? "",
          ),
        );
        writes.push(
          atomicWriteFile(
            join(
              prefixDir,
              gzipped !== null
                ? `${job.cacheKey}.gz`
                : `${job.cacheKey}.gz.skip`,
            ),
            gzipped ?? "",
          ),
        );
      }

      await Promise.all(writes);
    });
  } else if (misses.length > 4) {
    misses.sort((a, b) => b.size - a.size);

    const maxWorkers = args.concurrency ?? Math.max(2, availableParallelism());

    const workerCount = Math.min(maxWorkers, misses.length);
    const buckets = Array.from({ length: workerCount }, () => []);
    const loads = new Array(workerCount).fill(0);

    for (const job of misses) {
      let minIdx = 0;

      for (let i = 1; i < workerCount; i += 1) {
        if (loads[i] < loads[minIdx]) {
          minIdx = i;
        }
      }

      buckets[minIdx].push({
        filePath: job.filePath,
        body: job.body,
        cacheKey: job.cacheKey,
      });
      loads[minIdx] += job.size;
    }

    const workerUrl = new URL("./lib/precompress-worker.mjs", import.meta.url);

    const workerResults = await Promise.all(
      buckets.map((jobs) =>
        runWorkerBatch(workerUrl, {
          jobs,
          brotliQuality,
          gzipLevel,
          cacheDir,
        }),
      ),
    );

    for (const res of workerResults) {
      brotliFiles += res.brotliFiles;
      gzipFiles += res.gzipFiles;
    }
  }

  return {
    brotliFiles,
    gzipFiles,
    sourceFiles: candidateEntries.length,
  };
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("-h") || args.includes("--help")) {
    usage();

    return;
  }

  if (args.length > 1) {
    usage();
    process.exitCode = 1;

    return;
  }

  const distDir = resolve(args[0] ?? DEFAULT_DIST_DIR);

  if (!existsSync(distDir)) {
    console.error(
      `Missing ${distDir}. Run: pnpm exec turbo run build --filter=@omnyo/app`,
    );
    process.exitCode = 1;

    return;
  }

  const result = await precompressDirectory({ distDir });
  console.log(
    `precompressed ${result.sourceFiles} files (${result.brotliFiles} br, ${result.gzipFiles} gzip) in ${distDir}`,
  );
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  await main();
}
