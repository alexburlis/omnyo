import { execFile } from "node:child_process";
import { constants as fsConstants, existsSync, realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  resolveGitCommonCacheDir,
  sha256Hex,
} from "../../../scripts/lib/build-cache.mjs";

const execFileAsync = promisify(execFile);

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const packageRoot = resolve(scriptsDir, "..");

const workspaceRoot = resolve(packageRoot, "..", "..");

const defaultSourcePath = resolve(scriptsDir, "stall-resource-sampler.c");

const defaultOutputPath = resolve(
  packageRoot,
  "dist",
  "stall-resource-sampler",
);

const COMPILER_FLAGS = [
  "-O2",
  "-mmacosx-version-min=13.0",
  "-arch",
  "arm64",
  "-arch",
  "x86_64",
  "-Wall",
  "-Wextra",
  "-Werror",
];

export async function buildStallResourceSampler({
  sourcePath = defaultSourcePath,
  outputPath = defaultOutputPath,
} = {}) {
  if (process.platform !== "darwin") {
    return;
  }

  await mkdir(dirname(outputPath), { recursive: true });

  const cacheDir = resolveGitCommonCacheDir(
    workspaceRoot,
    "stall-sampler-v1",
    null,
  );

  let cachedBinaryPath = null;

  if (cacheDir !== null) {
    const sourceContent = await readFile(sourcePath);

    const cacheKey = sha256Hex(
      `${sha256Hex(sourceContent)}\0${COMPILER_FLAGS.join("\0")}\0${process.arch}`,
    );

    cachedBinaryPath = resolve(cacheDir, `${cacheKey}-stall-resource-sampler`);

    if (existsSync(cachedBinaryPath)) {
      await copyFile(
        cachedBinaryPath,
        outputPath,
        fsConstants.COPYFILE_FICLONE,
      );
      await chmod(outputPath, 0o755);

      return;
    }
  }

  await execFileAsync("/usr/bin/cc", [
    ...COMPILER_FLAGS,
    sourcePath,
    "-o",
    outputPath,
  ]);
  await chmod(outputPath, 0o755);

  if (cachedBinaryPath !== null) {
    await mkdir(dirname(cachedBinaryPath), { recursive: true });
    const tempPath = `${cachedBinaryPath}.${process.pid}.tmp`;

    try {
      await copyFile(outputPath, tempPath);
      await chmod(tempPath, 0o755);
      await rename(tempPath, cachedBinaryPath);
    } catch {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
  }
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  await buildStallResourceSampler();
}
