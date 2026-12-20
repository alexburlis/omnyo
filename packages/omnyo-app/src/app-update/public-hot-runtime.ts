import { createHash, type KeyObject } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { NpmAppRevision } from "@omnyo/config/app-update";
import { hostArtifactVerificationKeys } from "@omnyo/host-daemon-contract/host-artifact-signature";
import {
  hotDigest,
  verifyHotManifest,
  type PublicHotManifest,
} from "@omnyo/host-daemon-contract/public-hot-update";
import { z } from "zod";
import {
  formatNpmRevisionInstallDir,
  formatNpmRevisionPackageRoot,
  isUsableNpmRevision,
} from "./npm-revision.js";

const decompress = promisify(gunzip);

const MAX_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

const ALLOWED_TOP_DIRS = new Set([
  "server/dist/",
  "host-daemon/dist/",
  "dist/",
]);

const FORBIDDEN_BINARY_PATTERN =
  /\.(?:node|dylib|so|dll|exe|framework|xcframework)$/iu;

const FORBIDDEN_NAMES = new Set([
  "node_modules",
  ".git",
  "builtin-plugins",
  "plugin-sdk",
  "stall-resource-sampler",
  "OmnyoLocalVoice",
  "host-artifact.tgz",
  "host-artifact-signature.json",
  "host-artifact.json",
  "runtime-identity.json",
]);

export const hotRuntimeOverlayPayloadSchema = z.strictObject({
  version: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  files: z
    .array(
      z.strictObject({
        path: z.string().min(1),
        sha256: z.string().regex(/^[0-9a-f]{64}$/u),
        base64: z.string(),
      }),
    )
    .min(1)
    .max(4096),
});

export type HotRuntimeOverlayPayload = z.infer<
  typeof hotRuntimeOverlayPayloadSchema
>;

export function isSafeHotRuntimeOverlayPath(rawPath: string): boolean {
  if (
    rawPath.length === 0 ||
    rawPath.startsWith("/") ||
    rawPath.includes("\\") ||
    rawPath.includes("\0")
  ) {
    return false;
  }

  const normalized = posix.normalize(rawPath);

  if (
    normalized !== rawPath ||
    normalized === "." ||
    normalized.startsWith("..") ||
    normalized.includes("/../")
  ) {
    return false;
  }

  if (![...ALLOWED_TOP_DIRS].some((prefix) => normalized.startsWith(prefix))) {
    return false;
  }

  const segments = normalized.split("/");

  if (segments.some((segment) => FORBIDDEN_NAMES.has(segment))) {
    return false;
  }

  const leaf = segments.at(-1) ?? "";

  if (
    FORBIDDEN_BINARY_PATTERN.test(leaf) ||
    leaf.endsWith(".map") ||
    leaf.endsWith(".d.ts")
  ) {
    return false;
  }

  return true;
}

export async function computeLocalRuntimeCompatHash(args: {
  lockfilePath: string;
  desktopPackageJsonPath: string;
  omnyoAppPackageJsonPath: string;
}): Promise<string> {
  const hash = createHash("sha256");

  const entries: [string, string][] = [
    ["pnpm-lock.yaml", args.lockfilePath],
    ["apps/desktop/package.json", args.desktopPackageJsonPath],
    ["packages/omnyo-app/package.json", args.omnyoAppPackageJsonPath],
  ];

  for (const [label, filePath] of entries) {
    const raw = await readFile(filePath, "utf8");

    if (label.endsWith("package.json")) {
      const parsed = JSON.parse(raw) as {
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };

      hash.update(
        JSON.stringify({
          path: label,
          dependencies: parsed.dependencies ?? {},
          optionalDependencies: parsed.optionalDependencies ?? {},
        }),
      );
    } else {
      hash.update(label + "\0" + raw);
    }

    hash.update("\0");
  }

  return hash.digest("hex");
}

export async function decodeAndVerifyHotRuntimeOverlay(args: {
  compressedBytes: Uint8Array;
  expectedDigest: string;
  expectedNodeAbi?: string;
  expectedCompatHash: string;
  expectedProtocolVersion: number;
  manifest: PublicHotManifest;
}): Promise<HotRuntimeOverlayPayload> {
  if (args.manifest.schema !== 2 || args.manifest.runtime === null) {
    throw new Error("Public hot manifest does not carry a runtime overlay.");
  }

  const runtime = args.manifest.runtime;
  const nodeAbi = args.expectedNodeAbi ?? process.versions.modules;

  if (runtime.digest !== args.expectedDigest) {
    throw new Error("Hot runtime digest does not match signed manifest.");
  }

  if (hotDigest(args.compressedBytes) !== runtime.digest) {
    throw new Error("Downloaded hot runtime archive digest mismatch.");
  }

  if (runtime.nodeAbi !== nodeAbi) {
    throw new Error(
      `Hot runtime Node ABI mismatch (expected ${nodeAbi}, got ${runtime.nodeAbi}).`,
    );
  }

  if (runtime.runtimeCompatHash !== args.expectedCompatHash) {
    throw new Error("Hot runtime dependency compatibility hash mismatch.");
  }

  if (runtime.protocolVersion !== args.expectedProtocolVersion) {
    throw new Error("Hot runtime protocol version mismatch.");
  }

  const raw = await decompress(args.compressedBytes, {
    maxOutputLength: MAX_UNCOMPRESSED_BYTES,
  });

  const payload = hotRuntimeOverlayPayloadSchema.parse(
    JSON.parse(raw.toString("utf8")),
  );

  if (payload.protocolVersion !== runtime.protocolVersion) {
    throw new Error("Hot runtime payload protocol version mismatch.");
  }

  let totalDecodedBytes = 0;

  for (const file of payload.files) {
    if (!isSafeHotRuntimeOverlayPath(file.path)) {
      throw new Error(`Unsafe hot runtime overlay path: ${file.path}`);
    }

    const decoded = Buffer.from(file.base64, "base64");
    totalDecodedBytes += decoded.byteLength;

    if (totalDecodedBytes > MAX_UNCOMPRESSED_BYTES) {
      throw new Error("Hot runtime overlay exceeds maximum unpacked size.");
    }

    if (hotDigest(decoded) !== file.sha256) {
      throw new Error(`Hot runtime overlay checksum mismatch: ${file.path}`);
    }
  }

  return payload;
}

export interface StagePublicHotRuntimeArgs {
  dataDir: string;
  baseRevision: NpmAppRevision;
  baseCommit: string;
  expectedCompatHash: string;
  expectedProtocolVersion: number;
  expectedNodeAbi?: string;
  lastAppliedSequence?: number;
  signedPointer: unknown;
  compressedBytes: Uint8Array;
  keys?: readonly KeyObject[];
}

export async function stagePublicHotRuntimeRevision(
  args: StagePublicHotRuntimeArgs,
): Promise<NpmAppRevision> {
  const keys = args.keys ?? hostArtifactVerificationKeys();
  const manifest = verifyHotManifest(args.signedPointer, args.baseCommit, keys);

  if (manifest.schema !== 2 || manifest.runtime === null) {
    throw new Error("Signed public hot manifest has no runtime overlay.");
  }

  if (
    args.lastAppliedSequence !== undefined &&
    manifest.sequence <= args.lastAppliedSequence
  ) {
    throw new Error("Stale or replayed public hot runtime sequence.");
  }

  const payload = await decodeAndVerifyHotRuntimeOverlay({
    compressedBytes: args.compressedBytes,
    expectedDigest: manifest.runtime.digest,
    expectedNodeAbi: args.expectedNodeAbi,
    expectedCompatHash: args.expectedCompatHash,
    expectedProtocolVersion: args.expectedProtocolVersion,
    manifest,
  });

  const shortSha = manifest.runtime.sourceCommit.slice(0, 10);
  const targetVersion = `${args.baseRevision.version}-hot.${manifest.sequence}.${shortSha}`;
  const installDir = formatNpmRevisionInstallDir(args.dataDir, targetVersion);
  const packageRoot = formatNpmRevisionPackageRoot(args.dataDir, targetVersion);

  const baseInstallDir = formatNpmRevisionInstallDir(
    args.dataDir,
    args.baseRevision.version,
  );

  await rm(installDir, { recursive: true, force: true });

  try {
    await mkdir(dirname(installDir), { recursive: true });
    await cp(baseInstallDir, installDir, {
      force: false,
      mode: fsConstants.COPYFILE_FICLONE,
      recursive: true,
    });

    for (const file of payload.files) {
      const targetPath = join(packageRoot, file.path);
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, Buffer.from(file.base64, "base64"));
    }

    const pkgPath = join(packageRoot, "package.json");

    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as Record<
      string,
      unknown
    >;

    pkg.version = targetVersion;
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

    const staged: NpmAppRevision = {
      commit: manifest.runtime.sourceCommit,
      kind: "npm",
      packageRoot,
      version: targetVersion,
    };

    if (!isUsableNpmRevision(staged)) {
      throw new Error(
        `Staged hot runtime revision ${targetVersion} failed usability check.`,
      );
    }

    return staged;
  } catch (error) {
    await rm(installDir, { recursive: true, force: true });
    throw error;
  }
}
