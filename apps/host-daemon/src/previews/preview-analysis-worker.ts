import { brotliCompressSync, constants } from "node:zlib";
import type { PreparedAsset } from "./playground-analysis.js";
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
const previous: ReadonlyMap<string, PreparedAsset> = workerData.previous;

const results = new Map<string, PreparedAsset>();

for (const entry of sources) {
  const script = typeof entry === "string";
  const source: unknown = script ? entry : entry?.css;

  if (typeof source !== "string" || source.length > 4 * 1024 * 1024) continue;

  try {
    const key = (script ? "js:" : "css:") + previewDigest(source);
    const cached = previous.get(key);

    if (cached) {
      results.set(key, cached);
      continue;
    }

    const asset: PreparedAsset = {};

    if (script) {
      const plan = prepareJavaScript(source);

      if (!plan) continue;
      asset.plan = plan.encoded;
    }

    results.set(key, asset);

    if (source.length < 1024) continue;
    const bytes = Buffer.from(source);

    const compressed = brotliCompressSync(bytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 7 },
    });

    if (compressed.length < bytes.length)
      asset.brotliBase64 = compressed.toString("base64");
  } catch {
    // INVARIANT: Unsupported syntax follows the normal request-time parser.
    continue;
  }
}

parentPort?.postMessage(results);
