import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  hotDigest,
  hotMessage,
  publicHotManifest,
} from "@omnyo/host-daemon-contract/public-hot-update";
import { sign } from "node:crypto";
import {
  isSafeHotRuntimeOverlayPath,
  stagePublicHotRuntimeRevision,
} from "../src/app-update/public-hot-runtime.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), "omnyo-hot-runtime-test-"));
  tempDirs.push(dir);

  return dir;
}

function makeSignedFixture(options: {
  baseCommit: string;
  sourceCommit: string;
  sequence: number;
  nodeAbi: string;
  compatHash: string;
  protocolVersion: number;
  files: { path: string; content: string }[];
}) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");

  const payloadFiles = options.files.map((file) => {
    const buf = Buffer.from(file.content, "utf8");

    return {
      path: file.path,
      sha256: hotDigest(buf),
      base64: buf.toString("base64"),
    };
  });

  const compressed = gzipSync(
    JSON.stringify({
      version: "1.0.378",
      protocolVersion: options.protocolVersion,
      files: payloadFiles,
    }),
  );

  const manifest = publicHotManifest.parse({
    schema: 2,
    baseCommit: options.baseCommit,
    compatibilityHash: "1".repeat(64),
    sourceCommit: options.sourceCommit,
    sequence: options.sequence,
    slot: 0,
    web: null,
    plugins: [],
    runtime: {
      sourceCommit: options.sourceCommit,
      digest: hotDigest(compressed),
      size: compressed.length,
      nodeAbi: options.nodeAbi,
      protocolVersion: options.protocolVersion,
      runtimeCompatHash: options.compatHash,
    },
  });

  const signature = sign(null, hotMessage(manifest), privateKey).toString(
    "base64",
  );

  return {
    signedPointer: { manifest, signature },
    compressedBytes: compressed,
    keys: [publicKey],
  };
}

async function seedBaseRevision(dataDir: string, version: string) {
  const packageRoot = join(
    dataDir,
    "app-versions",
    version,
    "node_modules",
    "omnyo-app",
  );

  await Promise.all([
    mkdir(join(packageRoot, "dist"), { recursive: true }),
    mkdir(join(packageRoot, "server", "dist"), { recursive: true }),
    mkdir(join(packageRoot, "host-daemon", "dist"), { recursive: true }),
    mkdir(join(packageRoot, "app", "dist"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(
      join(packageRoot, "package.json"),
      JSON.stringify({ name: "omnyo-app", version }),
    ),
    writeFile(join(packageRoot, "dist", "omnyo-app.js"), "base-app"),
    writeFile(join(packageRoot, "server", "dist", "index.js"), "base-server"),
    writeFile(
      join(packageRoot, "host-daemon", "dist", "daemon-bundle.mjs"),
      "base-daemon",
    ),
    writeFile(join(packageRoot, "app", "dist", "index.html"), "<html></html>"),
  ]);

  return {
    kind: "npm" as const,
    packageRoot,
    version,
  };
}

describe("public-hot-runtime", () => {
  it("accepts only safe pure-JS runtime paths and blocks native binaries and traversal", () => {
    expect(isSafeHotRuntimeOverlayPath("server/dist/index.js")).toBe(true);
    expect(
      isSafeHotRuntimeOverlayPath("server/dist/drizzle/0192_test.sql"),
    ).toBe(true);
    expect(
      isSafeHotRuntimeOverlayPath("host-daemon/dist/daemon-bundle.mjs"),
    ).toBe(true);
    expect(isSafeHotRuntimeOverlayPath("dist/omnyo-app.js")).toBe(true);

    expect(isSafeHotRuntimeOverlayPath("../escape.js")).toBe(false);
    expect(isSafeHotRuntimeOverlayPath("/abs/server/dist/index.js")).toBe(
      false,
    );
    expect(isSafeHotRuntimeOverlayPath("server/dist/node_modules/x.js")).toBe(
      false,
    );
    expect(isSafeHotRuntimeOverlayPath("server/dist/native.node")).toBe(false);
    expect(isSafeHotRuntimeOverlayPath("server/dist/libvips.dylib")).toBe(
      false,
    );
    expect(
      isSafeHotRuntimeOverlayPath("server/dist/stall-resource-sampler"),
    ).toBe(false);
    expect(isSafeHotRuntimeOverlayPath("app/dist/index.html")).toBe(false);
    expect(isSafeHotRuntimeOverlayPath("server/dist/index.js.map")).toBe(false);
  });

  it("clones base revision, overlays verified pure-JS files, and preserves base files", async () => {
    const dataDir = await makeTempDir();
    const baseRevision = await seedBaseRevision(dataDir, "1.0.378");

    const fixture = makeSignedFixture({
      baseCommit: "a".repeat(40),
      sourceCommit: "b".repeat(40),
      sequence: 2,
      nodeAbi: process.versions.modules,
      compatHash: "9".repeat(64),
      protocolVersion: 274,
      files: [
        { path: "server/dist/index.js", content: "hot-server-v2" },
        {
          path: "host-daemon/dist/daemon-bundle.mjs",
          content: "hot-daemon-v2",
        },
      ],
    });

    const staged = await stagePublicHotRuntimeRevision({
      dataDir,
      baseRevision,
      baseCommit: "a".repeat(40),
      expectedCompatHash: "9".repeat(64),
      expectedProtocolVersion: 274,
      lastAppliedSequence: 1,
      ...fixture,
    });

    expect(staged.version).toBe("1.0.378-hot.2.bbbbbbbbbb");
    expect(
      await readFile(
        join(staged.packageRoot, "server", "dist", "index.js"),
        "utf8",
      ),
    ).toBe("hot-server-v2");
    expect(
      await readFile(join(staged.packageRoot, "dist", "omnyo-app.js"), "utf8"),
    ).toBe("base-app");
    expect(
      await readFile(
        join(baseRevision.packageRoot, "server", "dist", "index.js"),
        "utf8",
      ),
    ).toBe("base-server");
  });

  it("rejects ABI mismatch, compat hash mismatch, stale sequence, and native overwrite", async () => {
    const dataDir = await makeTempDir();
    const baseRevision = await seedBaseRevision(dataDir, "1.0.378");

    const baseArgs = {
      dataDir,
      baseRevision,
      baseCommit: "a".repeat(40),
      expectedCompatHash: "9".repeat(64),
      expectedProtocolVersion: 274,
    };

    const good = makeSignedFixture({
      baseCommit: "a".repeat(40),
      sourceCommit: "b".repeat(40),
      sequence: 3,
      nodeAbi: "999",
      compatHash: "9".repeat(64),
      protocolVersion: 274,
      files: [{ path: "server/dist/index.js", content: "hot" }],
    });

    await expect(
      stagePublicHotRuntimeRevision({ ...baseArgs, ...good }),
    ).rejects.toThrow(/ABI mismatch/u);

    const badCompat = makeSignedFixture({
      baseCommit: "a".repeat(40),
      sourceCommit: "b".repeat(40),
      sequence: 3,
      nodeAbi: process.versions.modules,
      compatHash: "8".repeat(64),
      protocolVersion: 274,
      files: [{ path: "server/dist/index.js", content: "hot" }],
    });

    await expect(
      stagePublicHotRuntimeRevision({ ...baseArgs, ...badCompat }),
    ).rejects.toThrow(/compatibility hash mismatch/u);

    const stale = makeSignedFixture({
      baseCommit: "a".repeat(40),
      sourceCommit: "b".repeat(40),
      sequence: 2,
      nodeAbi: process.versions.modules,
      compatHash: "9".repeat(64),
      protocolVersion: 274,
      files: [{ path: "server/dist/index.js", content: "hot" }],
    });

    await expect(
      stagePublicHotRuntimeRevision({
        ...baseArgs,
        lastAppliedSequence: 2,
        ...stale,
      }),
    ).rejects.toThrow(/Stale or replayed/u);

    const nativeOverlay = makeSignedFixture({
      baseCommit: "a".repeat(40),
      sourceCommit: "b".repeat(40),
      sequence: 4,
      nodeAbi: process.versions.modules,
      compatHash: "9".repeat(64),
      protocolVersion: 274,
      files: [{ path: "server/dist/evil.node", content: "bin" }],
    });

    await expect(
      stagePublicHotRuntimeRevision({ ...baseArgs, ...nativeOverlay }),
    ).rejects.toThrow(/Unsafe hot runtime overlay path/u);
  });
});
