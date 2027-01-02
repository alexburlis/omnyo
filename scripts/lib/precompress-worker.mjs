import { constants as zlibConstants, brotliCompress, gzip } from "node:zlib";
import { readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { parentPort } from "node:worker_threads";
import { promisify } from "node:util";
import { atomicWriteFile } from "./build-cache.mjs";

const compressBrotli = promisify(brotliCompress);

const compressGzip = promisify(gzip);

export async function compressAssetBuffers({
  body,
  filePath,
  brotliQuality,
  gzipLevel,
}) {
  const isWasm = extname(filePath) === ".wasm";

  const [brotli, gzipped] = await Promise.all([
    compressBrotli(body, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: brotliQuality,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: body.length,
        ...(isWasm
          ? {}
          : {
              [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
            }),
      },
    }),
    compressGzip(body, { level: gzipLevel }),
  ]);

  return {
    brotli: brotli.length < body.length ? brotli : null,
    gzip: gzipped.length < body.length ? gzipped : null,
  };
}

export async function compressAndWriteAsset(
  job,
  { brotliQuality, gzipLevel, cacheDir },
) {
  const { filePath, cacheKey } = job;

  const body =
    job.body === undefined
      ? await readFile(filePath)
      : Buffer.from(job.body.buffer, job.body.byteOffset, job.body.byteLength);

  const { brotli, gzip } = await compressAssetBuffers({
    body,
    filePath,
    brotliQuality,
    gzipLevel,
  });

  const writes = [];

  for (const [suffix, bytes] of [
    [".br", brotli],
    [".gz", gzip],
  ]) {
    const path = filePath + suffix;
    writes.push(
      bytes === null ? rm(path, { force: true }) : writeFile(path, bytes),
    );

    if (cacheDir !== null && cacheKey !== null) {
      const name = cacheKey + suffix + (bytes === null ? ".skip" : "");
      writes.push(
        atomicWriteFile(
          join(cacheDir, cacheKey.slice(0, 2), name),
          bytes ?? "",
        ),
      );
    }
  }

  await Promise.all(writes);

  return {
    brotliFiles: Number(brotli !== null),
    gzipFiles: Number(gzip !== null),
  };
}

if (parentPort !== null) {
  parentPort.on(
    "message",
    async ({ jobs, brotliQuality, gzipLevel, cacheDir }) => {
      try {
        let brotliFiles = 0;
        let gzipFiles = 0;

        for (const job of jobs) {
          const result = await compressAndWriteAsset(job, {
            brotliQuality,
            gzipLevel,
            cacheDir,
          });

          brotliFiles += result.brotliFiles;
          gzipFiles += result.gzipFiles;
        }

        parentPort.postMessage({ ok: true, brotliFiles, gzipFiles });
      } catch (error) {
        parentPort.postMessage({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );
}
