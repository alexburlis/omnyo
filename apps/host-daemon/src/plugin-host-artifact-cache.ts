import { join } from "node:path";
import { ensureCachedNodeArtifact } from "./node-artifact-cache.js";
import {
  generatedCacheDirectory,
  safePluginSegment,
} from "@omnyo/process-utils";
import type { HostDaemonLogger } from "./logger.js";

const PLUGIN_HOST_ARTIFACT_CACHE_SEGMENT = "plugin-host-artifacts";

export function pluginHostArtifactCacheDir(dataDir: string, pluginId: string) {
  return generatedCacheDirectory(
    join(
      dataDir,
      PLUGIN_HOST_ARTIFACT_CACHE_SEGMENT,
      safePluginSegment(pluginId),
    ),
  );
}

const ARTIFACT_FILE_NAME = "host.mjs";

export type FetchPluginHostArtifact = (args: {
  pluginId: string;
  digest: string;
  expectedByteLength: number;
}) => Promise<Uint8Array>;

export async function ensureCachedPluginHostArtifact(args: {
  dataDir: string;
  pluginId: string;
  digest: string;
  byteLength: number;
  fetchArtifact: FetchPluginHostArtifact;
  logger: Pick<HostDaemonLogger, "debug" | "warn">;
}): Promise<string> {
  return ensureCachedNodeArtifact({
    cacheDir: pluginHostArtifactCacheDir(args.dataDir, args.pluginId),
    digest: args.digest,
    byteLength: args.byteLength,
    fileName: ARTIFACT_FILE_NAME,
    fetchArtifact: ({ digest, byteLength }) =>
      args.fetchArtifact({
        pluginId: args.pluginId,
        digest,
        expectedByteLength: byteLength,
      }),
    logger: args.logger,
  });
}
