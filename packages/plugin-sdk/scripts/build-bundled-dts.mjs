import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import {
  atomicWriteFile,
  mapLimit,
  readPackageVersion,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "../../../scripts/lib/build-cache.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const pkgRoot = path.resolve(here, "..");

const pkgsDir = path.resolve(pkgRoot, "..");

const workspaceRoot = path.resolve(pkgsDir, "..");

process.chdir(workspaceRoot);

const STUBBED_MODULES = new Map([
  [
    path.join(pkgsDir, "server-contract/src/public-api.ts"),
    path.join(here, "public-api-stub.d.ts"),
  ],
  [
    path.join(pkgsDir, "server-contract/src/api-client.ts"),
    path.join(here, "api-client-stub.d.ts"),
  ],
]);

const outDir = path.join(pkgRoot, "bundled-types");

const { name: packageName, exports: packageExports } = JSON.parse(
  readFileSync(path.join(pkgRoot, "package.json"), "utf8"),
);

const outputs = Object.fromEntries(
  Object.values(packageExports).map((entry) => [
    path.basename(entry.types),
    path.join(pkgRoot, entry.source),
  ]),
);

const groups = ["backend", "providers", "app", "internal", "testing"];

const args = process.argv.slice(2);

if (args.length === 0) {
  const children = groups.map((group) =>
    spawn(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), "--group", group],
      { stdio: "inherit" },
    ),
  );

  try {
    await Promise.all(
      children.map(
        (child) =>
          new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", (code, signal) =>
              code === 0
                ? resolve()
                : reject(
                    new Error(`Declaration group failed: ${code ?? signal}`),
                  ),
            );
          }),
      ),
    );
  } catch (error) {
    for (const child of children)
      if (child.exitCode === null) child.kill("SIGTERM");
    throw error;
  }

  process.exit(0);
}

if (args.length !== 2 || args[0] !== "--group" || !groups.includes(args[1]))
  throw new Error("Expected --group backend|providers|app|internal|testing");

function groupOf(name) {
  if (name.includes("testing")) return "testing";

  if (name.includes("provider-bridge")) return "providers";

  if (name.includes("-internal-")) return "internal";

  if (name === "omnyo-plugin-sdk-app.d.ts") return "app";

  return "backend";
}

for (const name of Object.keys(outputs))
  if (groupOf(name) !== args[1]) delete outputs[name];

const EXTERNAL = [
  /^@tanstack\/react-query($|\/)/,
  /^node:/,
  /^@testing-library\/react($|\/)/,
  /^better-sqlite3/,
  /^hono($|\/)/,
  /^react($|\/|-)/,
  /^react-dom($|\/)/,
  /^zod($|\/)/,
];

const workspacePackages = new Map(
  readdirSync(pkgsDir).flatMap((directory) => {
    const root = path.join(pkgsDir, directory);
    const manifestPath = path.join(root, "package.json");

    if (!existsSync(manifestPath)) return [];
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

    return typeof manifest.name === "string"
      ? [[manifest.name, { root, exports: manifest.exports }]]
      : [];
  }),
);

function resolveWorkspaceSource(id) {
  const start = id.startsWith("@") ? id.indexOf("/") + 1 : 0;
  const boundary = id.indexOf("/", start);
  const name = boundary === -1 ? id : id.slice(0, boundary);
  const owner = workspacePackages.get(name);

  if (!owner) return null;
  const key = boundary === -1 ? "." : `.${id.slice(boundary)}`;
  const entry = owner.exports?.[key];
  const source = typeof entry === "string" ? entry : entry?.source;

  return source ? path.join(owner.root, source) : null;
}

const inlineWorkspace = {
  name: "inline-workspace",
  resolveId(id, importer) {
    if (importer) {
      const asTs = path.resolve(
        path.dirname(importer),
        id.replace(/\.js$/, ".ts"),
      );

      const stub = STUBBED_MODULES.get(asTs);

      if (stub) return stub;
    }

    const stub = STUBBED_MODULES.get(id);

    if (stub) return stub;

    return resolveWorkspaceSource(id);
  },
};

const groupName = args[1];

const outputEntries = Object.entries(outputs);

const packageRequire = createRequire(
  new URL("../package.json", import.meta.url),
);

const touchedFiles = new Set();

function trackTouchedFile(filePath) {
  if (!filePath || filePath.startsWith("\0")) return;
  const resolved = path.resolve(filePath);
  const rel = path.relative(workspaceRoot, resolved);

  if (
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    rel.includes(`${path.sep}node_modules${path.sep}`)
  ) {
    return;
  }

  touchedFiles.add(rel.split(path.sep).join("/"));
}

async function computeToolchainHash() {
  const [
    buildScriptSource,
    sharedEmitSource,
    normalizeSource,
    packageJsonSource,
    tsconfigSource,
    publicApiStub,
    apiClientStub,
    compilerManifest,
    rollupVersion,
    dtsVersion,
  ] = await Promise.all([
    readFile(fileURLToPath(import.meta.url), "utf8"),
    readFile(path.join(here, "shared-declaration-emit.mjs"), "utf8"),
    readFile(path.join(here, "normalize-bundled-dts.mjs"), "utf8"),
    readFile(path.join(pkgRoot, "package.json"), "utf8"),
    readFile(path.join(pkgRoot, "tsconfig.json"), "utf8"),
    readFile(path.join(here, "public-api-stub.d.ts"), "utf8"),
    readFile(path.join(here, "api-client-stub.d.ts"), "utf8"),

    readFile(packageRequire.resolve("typescript/package.json"), "utf8"),
    readPackageVersion(packageRequire, "rollup"),
    readPackageVersion(packageRequire, "rollup-plugin-dts"),
  ]);

  if (
    [rollupVersion, dtsVersion].some(
      (version) => version === "unknown" || version === "missing",
    )
  )
    return null;

  let normalizedPackageJson = packageJsonSource;

  try {
    const parsedManifest = JSON.parse(packageJsonSource);

    if (typeof parsedManifest === "object" && parsedManifest !== null) {
      delete parsedManifest.version;
      normalizedPackageJson = JSON.stringify(parsedManifest);
    }
  } catch {}

  return sha256Hex(
    [
      groupName,
      buildScriptSource,
      sharedEmitSource,
      normalizeSource,
      normalizedPackageJson,
      tsconfigSource,
      publicApiStub,
      apiClientStub,
      `typescript:${compilerManifest}`,
      `rollup:${rollupVersion}`,
      `rollup-plugin-dts:${dtsVersion}`,
    ].join("\0"),
  );
}

async function verifyCachedDeps(deps) {
  let needsRefresh = false;

  const results = await mapLimit(deps, 32, async ([relPath, prev]) => {
    const absPath = path.resolve(workspaceRoot, relPath);

    try {
      const info = await stat(absPath);

      if (!info.isFile()) return { ok: false, relPath, record: prev };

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

  if (results.some((entry) => !entry.ok)) return null;

  return {
    needsRefresh,
    deps: results.map((entry) => [entry.relPath, entry.record]),
  };
}

const cacheDir =
  process.env.OMNYO_DTS_CACHE === "0"
    ? null
    : resolveGitCommonCacheDir(workspaceRoot, "plugin-sdk-dts-v1", null);

const toolchainHash = cacheDir !== null ? await computeToolchainHash() : null;

const cacheMetaPath =
  toolchainHash !== null ? path.join(cacheDir, `${groupName}.meta.json`) : null;

let restoredFromCache = null;

if (cacheMetaPath !== null && existsSync(cacheMetaPath)) {
  try {
    const parsed = JSON.parse(await readFile(cacheMetaPath, "utf8"));

    if (
      parsed?.schema === 1 &&
      parsed.toolchainHash === toolchainHash &&
      Array.isArray(parsed.deps) &&
      typeof parsed.outputs === "object" &&
      parsed.outputs !== null &&
      outputEntries.every(
        ([fileName]) => typeof parsed.outputs[fileName] === "string",
      )
    ) {
      const verified = await verifyCachedDeps(parsed.deps);

      if (verified !== null) {
        restoredFromCache = parsed.outputs;

        if (verified.needsRefresh) {
          await atomicWriteFile(
            cacheMetaPath,
            JSON.stringify({
              schema: 1,
              toolchainHash,
              deps: verified.deps,
              outputs: parsed.outputs,
            }),
          );
        }
      }
    }
  } catch {}
}

if (restoredFromCache !== null) {
  writeOutputs(restoredFromCache);
} else {
  const [
    { rollup },
    { dts },
    { declarationId, sharedDeclarationEmit },
    { normalizeBundledDts },
  ] = await Promise.all([
    import("rollup"),
    import("rollup-plugin-dts"),
    import("./shared-declaration-emit.mjs"),
    import("./normalize-bundled-dts.mjs"),
  ]);

  const trackedResolveId = (id, importer) => {
    const resolved = inlineWorkspace.resolveId(id, importer);

    if (resolved) {
      trackTouchedFile(resolved);
    }

    return resolved;
  };

  const emitDeclarations = sharedDeclarationEmit(
    Object.values(outputs),
    trackedResolveId,
  );

  async function bundle(input) {
    const build = await rollup({
      input: declarationId(input),
      external: (id) =>
        id === packageName || EXTERNAL.some((pattern) => pattern.test(id)),
      plugins: [emitDeclarations, dts({ respectExternal: false })],
      onwarn(warning) {
        if (warning.code === "CIRCULAR_DEPENDENCY") return;
        console.warn(`[build-bundled-dts] ${warning.code}: ${warning.message}`);
      },
    });

    try {
      const { output } = await build.generate({ format: "es" });

      return output[0].code;
    } finally {
      await build.close();
    }
  }

  const HEADER = [
    "// Portable type declarations for `@omnyo/plugin-sdk`. Private",
    "// workspace contracts are flattened; public subpaths may reuse the",
    "// package root without requiring another private workspace package.",
    "//",
    "// The upstream source is preserved for selected merge integration:",
    "// and read the real source: https://github.com/get-bb/bb",
  ].join("\n");

  function generateBundle(entry) {
    return bundle(entry).then((code) =>
      normalizeBundledDts(`${HEADER}\n\n${code}`),
    );
  }

  const generated = Object.fromEntries(
    await Promise.all(
      outputEntries.map(async ([name, entry]) => [
        name,
        await generateBundle(entry),
      ]),
    ),
  );

  if (cacheMetaPath !== null && toolchainHash !== null) {
    for (const filePath of emitDeclarations.getInputFiles()) {
      trackTouchedFile(filePath);
    }

    const depRecords = (
      await mapLimit([...touchedFiles].sort(), 32, async (relPath) => {
        const absPath = path.resolve(workspaceRoot, relPath);

        try {
          const info = statSync(absPath);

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

    await atomicWriteFile(
      cacheMetaPath,
      JSON.stringify({
        schema: 1,
        toolchainHash,
        deps: depRecords,
        outputs: generated,
      }),
    );
  }

  writeOutputs(generated);
}

function writeOutputs(generated) {
  mkdirSync(outDir, { recursive: true });

  for (const [fileName, content] of Object.entries(generated)) {
    const target = path.join(outDir, fileName);
    const current = existsSync(target) ? readFileSync(target, "utf8") : null;

    if (current === content) {
      console.log(`Unchanged ${path.relative(pkgRoot, target)}`);
    } else {
      writeAtomically(target, content);
      console.log(`Wrote ${path.relative(pkgRoot, target)}`);
    }
  }
}

function writeAtomically(target, content) {
  const temporary = `${target}.${process.pid}.tmp`;

  try {
    writeFileSync(temporary, content);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}
