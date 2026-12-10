import {
  constants as fsConstants,
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import {
  atomicWriteFile,
  mapLimit,
  readPackageVersion,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "../../../scripts/lib/build-cache.mjs";

const selfPath = fileURLToPath(import.meta.url);

const here = path.dirname(selfPath);

const packageRoot = path.resolve(here, "..");

const packagesRoot = path.resolve(packageRoot, "..");

const workspaceRoot = path.resolve(packagesRoot, "..");

const defaultOutPath = path.join(packageRoot, "dist", "index.d.ts");

const defaultBundledTypesPath = path.join(
  packageRoot,
  "bundled-types",
  "index.d.ts",
);

const packageRequire = createRequire(
  new URL("../package.json", import.meta.url),
);

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function computeToolchainHash() {
  const [
    scriptSource,
    packageJsonSource,
    tsconfigSource,
    tsVersion,
    rollupVersion,
    dtsVersion,
    zodVersion,
    honoVersion,
  ] = await Promise.all([
    readFile(selfPath, "utf8"),
    readFile(path.join(packageRoot, "package.json"), "utf8"),
    readFile(path.join(packageRoot, "tsconfig.json"), "utf8"),
    readPackageVersion(packageRequire, "typescript"),
    readPackageVersion(packageRequire, "rollup"),
    readPackageVersion(packageRequire, "rollup-plugin-dts"),
    readPackageVersion(packageRequire, "zod"),
    readPackageVersion(packageRequire, "hono"),
  ]);

  let normalizedPackageJson = packageJsonSource;

  try {
    const parsedManifest = JSON.parse(packageJsonSource);

    if (isRecord(parsedManifest)) {
      delete parsedManifest.version;
      normalizedPackageJson = JSON.stringify(parsedManifest);
    }
  } catch {}

  return sha256Hex(
    [
      scriptSource,
      normalizedPackageJson,
      tsconfigSource,
      `typescript:${tsVersion}`,
      `rollup:${rollupVersion}`,
      `rollup-plugin-dts:${dtsVersion}`,
      `zod:${zodVersion}`,
      `hono:${honoVersion}`,
    ].join("\0"),
  );
}

function parseMeta(raw, expectedToolchainHash) {
  let parsed;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    !isRecord(parsed) ||
    parsed.schema !== 1 ||
    parsed.toolchainHash !== expectedToolchainHash ||
    typeof parsed.outputHash !== "string" ||
    !Array.isArray(parsed.deps)
  ) {
    return null;
  }

  const deps = [];

  for (const dep of parsed.deps) {
    if (
      !Array.isArray(dep) ||
      dep.length !== 2 ||
      typeof dep[0] !== "string" ||
      !isRecord(dep[1]) ||
      typeof dep[1].mtimeMs !== "number" ||
      typeof dep[1].size !== "number" ||
      typeof dep[1].sha256 !== "string"
    ) {
      return null;
    }

    deps.push([
      dep[0],
      {
        mtimeMs: dep[1].mtimeMs,
        size: dep[1].size,
        sha256: dep[1].sha256,
      },
    ]);
  }

  return {
    schema: 1,
    toolchainHash: expectedToolchainHash,
    outputHash: parsed.outputHash,
    deps,
  };
}

async function verifyDeps(deps) {
  let needsRefresh = false;

  const results = await mapLimit(deps, 32, async ([relPath, prev]) => {
    const absPath = path.resolve(workspaceRoot, relPath);

    try {
      const info = await stat(absPath);

      if (!info.isFile()) {
        return { ok: false, relPath, record: prev };
      }

      if (info.mtimeMs === prev.mtimeMs && info.size === prev.size) {
        return { ok: true, relPath, record: prev };
      }

      const content = await readFile(absPath);

      if (sha256Hex(content) !== prev.sha256) {
        return { ok: false, relPath, record: prev };
      }

      needsRefresh = true;

      return {
        ok: true,
        relPath,
        record: {
          mtimeMs: info.mtimeMs,
          size: info.size,
          sha256: prev.sha256,
        },
      };
    } catch {
      return { ok: false, relPath, record: prev };
    }
  });

  if (results.some((entry) => !entry.ok)) {
    return null;
  }

  return {
    needsRefresh,
    deps: results.map((entry) => [entry.relPath, entry.record]),
  };
}

async function tryRestoreFromCache({
  metaPath,
  dtsSourcePath,
  expectedOutputHash,
  toolchainHash,
  outPath,
  refreshMeta,
}) {
  if (!existsSync(metaPath) || !existsSync(dtsSourcePath)) {
    return false;
  }

  const meta = parseMeta(await readFile(metaPath, "utf8"), toolchainHash);

  if (meta === null) {
    return false;
  }

  if (
    expectedOutputHash !== undefined &&
    meta.outputHash !== expectedOutputHash
  ) {
    return false;
  }

  const verified = await verifyDeps(meta.deps);

  if (verified === null) {
    return false;
  }

  const dtsBytes = await readFile(dtsSourcePath);

  if (sha256Hex(dtsBytes) !== meta.outputHash) {
    return false;
  }

  if (path.resolve(dtsSourcePath) !== path.resolve(outPath)) {
    await mkdir(path.dirname(outPath), { recursive: true });
    await copyFile(dtsSourcePath, outPath, fsConstants.COPYFILE_FICLONE);
  }

  if (refreshMeta && verified.needsRefresh) {
    await atomicWriteFile(
      metaPath,
      JSON.stringify({
        schema: 1,
        toolchainHash,
        outputHash: meta.outputHash,
        deps: verified.deps,
      }),
    );
  }

  return {
    outputHash: meta.outputHash,
    dtsBytes,
    deps: verified.deps,
  };
}

export async function buildPublicSdkDeclarations({
  outPath = defaultOutPath,
  bundledTypesPath = defaultBundledTypesPath,
} = {}) {
  const resolvedOutPath = path.resolve(outPath);
  const resolvedBundledTypesPath = path.resolve(bundledTypesPath);
  const toolchainHash = await computeToolchainHash();

  const cacheDir = resolveGitCommonCacheDir(
    workspaceRoot,
    "public-sdk-dts-v1",
    null,
  );

  const relPackageRoot = path
    .relative(workspaceRoot, packageRoot)
    .split(path.sep)
    .join("/");

  const worktreeKey = sha256Hex(
    relPackageRoot && !relPackageRoot.startsWith("..")
      ? relPackageRoot
      : packageRoot,
  );

  const cacheMetaPath = cacheDir
    ? path.join(cacheDir, "meta", `${worktreeKey}.json`)
    : null;

  if (
    cacheDir !== null &&
    cacheMetaPath !== null &&
    existsSync(cacheMetaPath)
  ) {
    const meta = parseMeta(
      await readFile(cacheMetaPath, "utf8"),
      toolchainHash,
    );

    if (meta !== null) {
      const blobPath = path.join(cacheDir, "blobs", `${meta.outputHash}.d.ts`);

      const restored = await tryRestoreFromCache({
        metaPath: cacheMetaPath,
        dtsSourcePath: blobPath,
        expectedOutputHash: meta.outputHash,
        toolchainHash,
        outPath: resolvedOutPath,
        refreshMeta: true,
      });

      if (restored) {
        if (resolvedOutPath === resolvedBundledTypesPath) {
          await atomicWriteFile(
            `${resolvedBundledTypesPath}.meta.json`,
            JSON.stringify({
              schema: 1,
              toolchainHash,
              outputHash: restored.outputHash,
              deps: restored.deps,
            }),
          );
        }

        return { cached: true, outPath: resolvedOutPath };
      }
    }
  }

  const sidecarMetaPath = `${resolvedBundledTypesPath}.meta.json`;

  if (
    resolvedOutPath !== resolvedBundledTypesPath &&
    existsSync(sidecarMetaPath) &&
    existsSync(resolvedBundledTypesPath)
  ) {
    const restored = await tryRestoreFromCache({
      metaPath: sidecarMetaPath,
      dtsSourcePath: resolvedBundledTypesPath,
      toolchainHash,
      outPath: resolvedOutPath,
      refreshMeta: false,
    });

    if (restored) {
      if (cacheDir !== null && cacheMetaPath !== null) {
        const blobPath = path.join(
          cacheDir,
          "blobs",
          `${restored.outputHash}.d.ts`,
        );

        await mkdir(path.dirname(blobPath), { recursive: true });
        await atomicWriteFile(blobPath, restored.dtsBytes);
        await atomicWriteFile(
          cacheMetaPath,
          JSON.stringify({
            schema: 1,
            toolchainHash,
            outputHash: restored.outputHash,
            deps: restored.deps,
          }),
        );
      }

      return { cached: true, outPath: resolvedOutPath };
    }
  }

  const touchedManifests = new Set();

  function resolveWorkspaceSource(id) {
    const match = /^@omnyo\/([^/]+)(\/.*)?$/u.exec(id);

    if (!match) return null;
    const packageDirectory = path.join(packagesRoot, match[1]);
    const manifestPath = path.join(packageDirectory, "package.json");

    if (!existsSync(manifestPath)) return null;
    touchedManifests.add(manifestPath);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const key = match[2] ? `.${match[2]}` : ".";
    const entry = manifest.exports?.[key];

    const source =
      typeof entry === "string"
        ? entry
        : (entry?.source ?? entry?.types ?? entry?.default);

    return source ? path.join(packageDirectory, source) : null;
  }

  const inlineWorkspace = {
    name: "inline-workspace-source",
    resolveId(id) {
      return resolveWorkspaceSource(id);
    },
  };

  const build = await rollup({
    input: path.join(packageRoot, "src/public-sdk.ts"),
    external: [/^zod($|\/)/u],
    plugins: [
      inlineWorkspace,
      dts({
        respectExternal: false,
        compilerOptions: {
          baseUrl: packagesRoot,
          paths: {
            "@omnyo/host-daemon-contract/hono-typed-routes": [
              "host-daemon-contract/src/hono-typed-routes/index.ts",
            ],
          },
        },
      }),
    ],
    onwarn(warning) {
      if (warning.code !== "CIRCULAR_DEPENDENCY") {
        console.warn(
          `[build-public-sdk-dts] ${warning.code}: ${warning.message}`,
        );
      }
    },
  });

  let watchFiles;

  try {
    await mkdir(path.dirname(resolvedOutPath), { recursive: true });

    await build.write({
      file: resolvedOutPath,
      format: "es",
    });

    watchFiles = build.watchFiles;
  } finally {
    await build.close();
  }

  const generatedBytes = await readFile(resolvedOutPath);

  const depCandidates = new Set();

  for (const filePath of [...watchFiles, ...touchedManifests]) {
    if (!filePath || filePath.startsWith("\0")) continue;
    const absPath = path.resolve(filePath);
    const relPath = path.relative(workspaceRoot, absPath);

    if (
      relPath.startsWith("..") ||
      path.isAbsolute(relPath) ||
      relPath.includes(`${path.sep}node_modules${path.sep}`) ||
      !existsSync(absPath)
    ) {
      continue;
    }

    depCandidates.add(relPath.split(path.sep).join("/"));
  }

  const depRecords = (
    await mapLimit([...depCandidates].sort(), 32, async (relPath) => {
      const absPath = path.resolve(workspaceRoot, relPath);

      try {
        const info = await stat(absPath);

        if (!info.isFile()) return null;
        const content = await readFile(absPath);

        return [
          relPath,
          {
            mtimeMs: info.mtimeMs,
            size: info.size,
            sha256: sha256Hex(content),
          },
        ];
      } catch {
        return null;
      }
    })
  ).filter((entry) => entry !== null);

  const outputHash = sha256Hex(generatedBytes);

  const metaPayload = JSON.stringify({
    schema: 1,
    toolchainHash,
    outputHash,
    deps: depRecords,
  });

  if (cacheDir !== null && cacheMetaPath !== null) {
    const blobPath = path.join(cacheDir, "blobs", `${outputHash}.d.ts`);
    await mkdir(path.dirname(blobPath), { recursive: true });
    await atomicWriteFile(blobPath, generatedBytes);
    await atomicWriteFile(cacheMetaPath, metaPayload);
  }

  if (resolvedOutPath === resolvedBundledTypesPath) {
    await atomicWriteFile(`${resolvedBundledTypesPath}.meta.json`, metaPayload);
  }

  return { cached: false, outPath: resolvedOutPath };
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  const outFlagIndex = process.argv.indexOf("--out");
  const outArg = outFlagIndex >= 0 ? process.argv[outFlagIndex + 1] : undefined;

  await buildPublicSdkDeclarations(
    outArg ? { outPath: path.resolve(process.cwd(), outArg) } : undefined,
  );
}
