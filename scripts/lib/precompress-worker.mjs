import { constants as zlibConstants, brotliCompress, gzip } from "node:zlib";
import { readFile } from "node:fs/promises";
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

if (parentPort !== null) {
  parentPort.on(
    "message",
    async ({ jobs, brotliQuality, gzipLevel, cacheDir }) => {
      try {
        let brotliFiles = 0;
        let gzipFiles = 0;

        for (const job of jobs) {
          const body =
            job.body !== undefined
              ? Buffer.from(
                  job.body.buffer,
                  job.body.byteOffset,
                  job.body.byteLength,
                )
              : await readFile(job.filePath);

          const { brotli, gzip: gzipped } = await compressAssetBuffers({
            body,
            filePath: job.filePath,
            brotliQuality,
            gzipLevel,
          });

          const writes = [];

          if (brotli !== null) {
            brotliFiles += 1;
            writes.push(atomicWriteFile(`${job.filePath}.br`, brotli));
          }

          if (gzipped !== null) {
            gzipFiles += 1;
            writes.push(atomicWriteFile(`${job.filePath}.gz`, gzipped));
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
