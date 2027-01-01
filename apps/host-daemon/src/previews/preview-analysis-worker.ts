import { brotliCompressSync, constants } from "node:zlib";
import type { PreparedScript } from "./playground-analysis.js";
import { parentPort, workerData } from "node:worker_threads";
import {
  prepareJavaScript,
  previewDigest,
} from "@omnyo/host-daemon-contract/preview-javascript";

const sources: unknown = JSON.parse(
  Buffer.from(workerData.payload).toString("utf8"),
);

if (!Array.isArray(sources) || sources.length > 128)
  throw new Error("Invalid preview batch");

// INVARIANT: Only reuse daemon-produced entries for identical bytes in the last build of this run.
const previous: ReadonlyMap<string, PreparedScript> = workerData.previous;

const results = new Map<string, PreparedScript>();

for (const source of sources) {
  if (typeof source !== "string" || source.length > 4 * 1024 * 1024) continue;

  try {
    if (previous.size) {
      const digest = previewDigest(source);
      const cached = previous.get(digest);

      if (cached) {
        results.set(digest, cached);
        continue;
      }
    }

    const plan = prepareJavaScript(source);

    if (!plan) continue;
    const script: PreparedScript = { plan: plan.encoded };
    results.set(plan.digest, script);

    if (source.length < 1024) continue;
    const bytes = Buffer.from(source);

    const compressed = brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    });

    if (compressed.length < bytes.length)
      script.brotliBase64 = compressed.toString("base64");
  } catch {
    // INVARIANT: Unsupported syntax follows the normal request-time parser.
    continue;
  }
}

parentPort?.postMessage(results);
