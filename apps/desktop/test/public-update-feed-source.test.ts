import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeIdentityDigest } from "@omnyo/server-archive/runtime-identity";
import { afterEach, describe, expect, it } from "vitest";
import { readPublicFeedSourceCommit } from "../scripts/public-update-feed-source.mjs";

const SOURCE = "a".repeat(40);

const scratchPaths: string[] = [];

type Platform = Parameters<typeof readPublicFeedSourceCommit>[0]["platform"];

function sha256(bytes: string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function makeRuntime(platform: Platform, htmlSource = SOURCE) {
  const appRoot = await mkdtemp(join(tmpdir(), "omnyo-feed-source-"));
  scratchPaths.push(appRoot);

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

  const webDist = join(runtimeRoot, "app", "dist");
  const runtimeDist = join(runtimeRoot, "dist");
  const html = `<meta name="omnyo-web-source" content="${htmlSource}">`;

  const manifest = JSON.stringify({
    schema: 1,
    sourceCommit: SOURCE,
    compatibilityHash: "b".repeat(64),
    files: [
      {
        path: "index.html",
        size: Buffer.byteLength(html),
        sha256: sha256(html),
      },
    ],
  });

  const files = [
    { path: "app/dist/index.html", sha256: sha256(html) },
    { path: "app/dist/web-build.json", sha256: sha256(manifest) },
  ];

  const runtimeSha256 = runtimeIdentityDigest(files);

  await Promise.all([
    mkdir(webDist, { recursive: true }),
    mkdir(runtimeDist, { recursive: true }),
  ]);
  await Promise.all([
    writeFile(join(webDist, "index.html"), html),
    writeFile(join(webDist, "web-build.json"), manifest),
    writeFile(
      join(runtimeDist, "runtime-identity.json"),
      JSON.stringify({
        schemaVersion: 1,
        runtimeVersion: "1.0.352",
        hostDaemonProtocolVersion: 1,
        files,
        runtimeSha256,
      }),
    ),
  ]);

  return { appRoot, platform, runtimeSha256, webDist };
}

afterEach(async () => {
  await Promise.all(
    scratchPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("public update feed source commit", () => {
  it.each(["macos", "windows", "linux"] as const)(
    "uses the source SHA of the verified %s packaged shell",
    async (platform) => {
      const fixture = await makeRuntime(platform);

      await expect(readPublicFeedSourceCommit(fixture)).resolves.toBe(SOURCE);
    },
  );

  it("rejects a web source from a different verified runtime", async () => {
    const fixture = await makeRuntime("windows");

    await expect(
      readPublicFeedSourceCommit({
        ...fixture,
        runtimeSha256: "c".repeat(64),
      }),
    ).rejects.toThrow("does not match the verified artifact");
  });

  it("rejects a manifest that changed after artifact verification", async () => {
    const fixture = await makeRuntime("linux");
    await writeFile(join(fixture.webDist, "web-build.json"), "{}");

    await expect(readPublicFeedSourceCommit(fixture)).rejects.toThrow(
      "web file differs from the verified artifact",
    );
  });

  it("rejects inconsistent source stamping even when the artifact inventory matches", async () => {
    const fixture = await makeRuntime("macos", "d".repeat(40));

    await expect(readPublicFeedSourceCommit(fixture)).rejects.toThrow(
      "manifest and index source commits differ",
    );
  });
});
