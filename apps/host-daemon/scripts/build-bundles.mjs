import { publicBetaCollectionPlugins } from "../../../scripts/public-beta-collection.mjs";
import { realpathSync } from "node:fs";
import { chmod, copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { bundleTargets } from "./bundle-manifest.mjs";
import {
  createNativeExternalPatterns,
  externalPackagePatterns,
  finalizeSplitOutput,
  splitOutputOptions,
} from "../../../scripts/build-utils.mjs";
import { zodLocaleStubPlugin } from "../../../packages/plugin-build/src/zod-locale-stub.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const packageRoot = resolve(scriptsDir, "..");

const workspaceRoot = resolve(packageRoot, "..", "..");

async function buildBundleTarget(target) {
  await mkdir(dirname(target.outfile), { recursive: true });
  const split = target.splitting ? splitOutputOptions(target.outfile) : null;

  if (split) {
    await rm(split.chunkDir, { force: true, recursive: true });
  }

  await build({
    banner: {
      js: target.banner,
    },
    bundle: true,
    conditions: ["source"],
    entryPoints: [target.entryPoint],
    external: [
      ...createNativeExternalPatterns({
        bundledPackages: target.bundledPackages,
      }),
      ...externalPackagePatterns(target.externalPackages ?? []),
    ],
    format: "esm",
    legalComments: "none",
    minify: true,
    plugins: [zodLocaleStubPlugin(), ...publicBetaCollectionPlugins()],
    ...(split ? split.esbuild : { outfile: target.outfile }),
    platform: "node",
    sourcemap: false,
    target: "node22",
  });

  if (split) {
    await finalizeSplitOutput(target.outfile);
  }

  if (target.executable) {
    await chmod(target.outfile, 0o755);
  }

  const bundleStats = await stat(target.outfile);

  return `${target.label}: ${bundleStats.size} bytes`;
}

export async function buildHostDaemonBundles() {
  const summaries = await Promise.all(
    bundleTargets.map((target) => buildBundleTarget(target)),
  );

  for (const summary of summaries) {
    console.log(summary);
  }

  const titleCommandPath = resolve(
    workspaceRoot,
    "apps",
    "cli",
    "bin",
    "title",
  );

  const outputTitleCommandPath = resolve(packageRoot, "dist", "title");

  await mkdir(dirname(outputTitleCommandPath), { recursive: true });
  await copyFile(titleCommandPath, outputTitleCommandPath);
  await chmod(outputTitleCommandPath, 0o755);
  await writeFile(
    resolve(packageRoot, "dist", "omnyo.cmd"),
    '@echo off\r\nnode "%~dp0omnyo" %*\r\n',
  );
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  void buildHostDaemonBundles().catch((error) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);

    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
