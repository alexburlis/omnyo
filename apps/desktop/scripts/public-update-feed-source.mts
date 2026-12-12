import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readRuntimeIdentity } from "@omnyo/server-archive/runtime-identity";
import { webBuildSchema } from "@omnyo/server-contract";

const WEB_BUILD_PATH = "app/dist/web-build.json";

const WEB_INDEX_PATH = "app/dist/index.html";

const SOURCE_META =
  /<meta\s+name="omnyo-web-source"\s+content="([a-f0-9]{40})"\s*\/?\s*>/gu;

export async function readPublicFeedSourceCommit({
  appRoot,
  platform,
  runtimeSha256,
}: {
  appRoot: string;
  platform: "macos" | "windows" | "linux";
  runtimeSha256: string;
}): Promise<string> {
  const resources =
    platform === "macos"
      ? join(appRoot, "Contents", "Resources")
      : join(appRoot, "resources");

  const runtimeRoot = join(
    resources,
    "app.asar.unpacked",
    "node_modules",
    "omnyo-app",
  );

  const [identity, manifest, html] = await Promise.all([
    readRuntimeIdentity(runtimeRoot),
    readFile(join(runtimeRoot, WEB_BUILD_PATH)),
    readFile(join(runtimeRoot, WEB_INDEX_PATH)),
  ]);

  if (identity.runtimeSha256 !== runtimeSha256) {
    throw new Error(
      "Public feed web build does not match the verified artifact",
    );
  }

  for (const [path, bytes] of [
    [WEB_BUILD_PATH, manifest],
    [WEB_INDEX_PATH, html],
  ] as const) {
    const expected = identity.files.find((file) => file.path === path);
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    if (expected?.sha256 !== sha256) {
      throw new Error(
        `Public feed web file differs from the verified artifact: ${path}`,
      );
    }
  }

  const build = webBuildSchema.parse(JSON.parse(manifest.toString("utf8")));
  const markers = [...html.toString("utf8").matchAll(SOURCE_META)];

  if (markers.length !== 1 || markers[0]?.[1] !== build.sourceCommit) {
    throw new Error("Packaged web manifest and index source commits differ");
  }

  return build.sourceCommit;
}
