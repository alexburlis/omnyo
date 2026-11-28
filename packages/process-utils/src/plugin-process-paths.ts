import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export type PluginProcessDataKind = "host-data" | "bridge-data";

export const PLUGIN_PROCESS_DATA_KINDS: readonly PluginProcessDataKind[] = [
  "host-data",
  "bridge-data",
];

export function safePluginSegment(pluginId: string): string {
  const trimmed = pluginId.trim();

  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  ) {
    throw new Error(`Invalid plugin identifier segment: ${pluginId}`);
  }

  const encoded = encodeURIComponent(pluginId);

  if (encoded === "." || encoded === "..") {
    throw new Error(`Invalid plugin identifier segment: ${pluginId}`);
  }

  return encoded;
}

export async function ensurePluginProcessDataDir(args: {
  daemonDataDir: string;
  pluginId: string;
  kind: PluginProcessDataKind;
}): Promise<string> {
  const directory = join(
    args.daemonDataDir,
    "plugins",
    safePluginSegment(args.pluginId),
    args.kind,
  );

  await mkdir(directory, { recursive: true });

  return directory;
}
