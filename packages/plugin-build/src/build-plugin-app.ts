import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve } from "node:path";
import { derivePluginId } from "@omnyo/domain";
import type { Metafile, Plugin } from "esbuild";
import {
  PLUGIN_THEME_CSS,
  TW_ANIMATE_CSS,
} from "./generated/plugin-theme.generated.js";
import { renameIntoPlace } from "./rename-into-place.js";
import { RUNTIME_EXPORT_MANIFEST } from "./generated/runtime-export-manifest.generated.js";
import { type PluginBuildToolchain } from "./toolchain.js";
import { createPluginArtifactMeta } from "./plugin-artifact-meta.js";
import { withEsbuildService } from "./esbuild-service.js";
import {
  isRecord,
  readPluginPackageJsonFile,
  resolveManifestEntryFile,
  validatePluginBuildManifest,
} from "./plugin-manifest.js";
import {
  PLUGIN_SDK_APP_SPECIFIER,
  RUNTIME_SLOT_BY_SPECIFIER,
  SHARED_DUAL_RUNTIME_SLOT_BY_SPECIFIER,
  SHARED_UI_ICON_SPECIFIER,
  SHARED_UI_NATIVE_CONTEXT_MENU_SPECIFIER,
  SHARED_UI_NATIVE_PRESENTATION_SPECIFIER,
  SHARED_UI_QUESTION_FORM_HOST_SPECIFIER,
  SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER,
} from "./runtime-shims.mjs";
import {
  pluginScopeRoots,
  scopePluginUtilities,
} from "./scope-plugin-utilities.js";
import {
  ZOD_LOCALE_STUB_NAMESPACE,
  zodLocaleStubPlugin,
} from "./zod-locale-stub.mjs";

export {
  RUNTIME_SLOT_BY_SPECIFIER,
  SHARED_DUAL_RUNTIME_SLOT_BY_SPECIFIER,
  SHIMMED_TYPE_PACKAGES,
} from "./runtime-shims.mjs";

const SHARED_UI_SOURCE_IMPORTER = /[\\/]shared-ui[\\/]src[\\/]/;

const SHARED_UI_RUNTIME_MODULES: ReadonlyMap<string, string> = new Map([
  [
    "/shared-ui/src/components/ui/native-presentation-context",
    SHARED_UI_NATIVE_PRESENTATION_SPECIFIER,
  ],
  [
    "/shared-ui/src/components/ui/native-context-menu",
    SHARED_UI_NATIVE_CONTEXT_MENU_SPECIFIER,
  ],
  ["/shared-ui/src/components/ui/icon", SHARED_UI_ICON_SPECIFIER],
  [
    "/shared-ui/src/components/ui/question-form-host",
    SHARED_UI_QUESTION_FORM_HOST_SPECIFIER,
  ],
  [
    "/shared-ui/src/components/ui/voice-input-textarea",
    SHARED_UI_VOICE_INPUT_TEXTAREA_SPECIFIER,
  ],
]);

export function sharedUiRuntimeModuleFor(
  importPath: string,
  importer: string,
): string | null {
  if (!SHARED_UI_SOURCE_IMPORTER.test(importer)) return null;

  const resolved = resolve(dirname(importer), importPath)
    .replace(/\\/g, "/")
    .replace(/\.(?:tsx?|jsx?)$/, "");

  for (const [suffix, specifier] of SHARED_UI_RUNTIME_MODULES) {
    if (resolved.endsWith(suffix)) return specifier;
  }

  return null;
}

let freshFacadeImportSequence = 0;

async function freshModuleExports(moduleUrl: string): Promise<string[]> {
  const freshUrl = new URL(moduleUrl);
  freshUrl.searchParams.set(
    "omnyo-plugin-build",
    String(++freshFacadeImportSequence),
  );
  const moduleNamespace = await import(freshUrl.href);

  return Object.keys(moduleNamespace).sort();
}

async function shimExportsOf(
  specifier: string,
  pluginSdkAppModuleUrl: string | undefined,
): Promise<readonly string[]> {
  if (specifier === PLUGIN_SDK_APP_SPECIFIER) {
    if (pluginSdkAppModuleUrl !== undefined) {
      return freshModuleExports(pluginSdkAppModuleUrl);
    }

    let resolvedModuleUrl: string;

    try {
      resolvedModuleUrl = import.meta.resolve(PLUGIN_SDK_APP_SPECIFIER);
    } catch {
      const names = RUNTIME_EXPORT_MANIFEST[specifier];

      if (!names) {
        throw new Error(`no runtime export manifest entry for "${specifier}"`);
      }

      return names;
    }

    return freshModuleExports(resolvedModuleUrl);
  }

  const names = RUNTIME_EXPORT_MANIFEST[specifier];

  if (!names) {
    throw new Error(`no runtime export manifest entry for "${specifier}"`);
  }

  return names;
}

async function shimModuleSource(
  specifier: string,
  slot: string,
  pluginSdkAppModuleUrl: string | undefined,
): Promise<string> {
  const names = await shimExportsOf(specifier, pluginSdkAppModuleUrl);

  return [
    `const runtime = globalThis.__omnyoPluginRuntime;`,
    `if (runtime == null || runtime.${slot} == null) {`,
    `  throw new Error(${JSON.stringify(
      `Cannot load "${specifier}": this bundle must be loaded by the Omnyo app, which provides the shared plugin runtime (globalThis.__omnyoPluginRuntime).`,
    )});`,
    `}`,
    `const mod = runtime.${slot};`,
    `export default ("default" in mod ? mod.default : mod);`,
    `export const {`,
    ...names.map((name) => `  ${name},`),
    `} = mod;`,
    ``,
  ].join("\n");
}

const HOST_ZOD_MAJOR = 4;

const SHIM_NAMESPACE = "omnyo-plugin-runtime-shim";

const SHIM_FILTER = new RegExp(
  `^(${Object.keys(RUNTIME_SLOT_BY_SPECIFIER)
    .map((specifier) => specifier.replace(/[/@.-]/g, "\\$&"))
    .join("|")})$`,
);

function shouldShimBareZod(resolveDir: string): boolean {
  try {
    const req = createRequire(join(resolveDir, "package.json"));
    const zodPkgPath = req.resolve("zod/package.json");

    const parsed = JSON.parse(readFileSync(zodPkgPath, "utf8")) as {
      version?: unknown;
    };

    if (typeof parsed.version !== "string") return false;
    const match = /^(\d+)\./u.exec(parsed.version.trim());

    return match !== null && Number(match[1]) === HOST_ZOD_MAJOR;
  } catch {
    return true;
  }
}

export function runtimeShimPlugin(pluginSdkAppModuleUrl?: string): Plugin {
  return {
    name: "omnyo-plugin-runtime-shims",
    setup(build) {
      build.onResolve({ filter: SHIM_FILTER }, (args) => ({
        path: args.path,
        namespace: SHIM_NAMESPACE,
      }));
      build.onResolve({ filter: /^zod$/ }, (args) =>
        shouldShimBareZod(args.resolveDir)
          ? { path: args.path, namespace: SHIM_NAMESPACE }
          : undefined,
      );
      build.onResolve(
        {
          filter:
            /(^|\/)(icon|question-form-host|voice-input-textarea|native-presentation-context|native-context-menu)(\.[jt]sx?)?$/,
        },
        (args) => {
          if (args.namespace !== "file" || !args.path.startsWith(".")) {
            return undefined;
          }

          const specifier = sharedUiRuntimeModuleFor(args.path, args.importer);

          return specifier === null
            ? undefined
            : { path: specifier, namespace: SHIM_NAMESPACE };
        },
      );
      build.onLoad(
        { filter: /.*/, namespace: SHIM_NAMESPACE },
        async (args) => ({
          contents: await shimModuleSource(
            args.path,
            RUNTIME_SLOT_BY_SPECIFIER[args.path] ??
              SHARED_DUAL_RUNTIME_SLOT_BY_SPECIFIER[args.path] ??
              args.path,
            pluginSdkAppModuleUrl,
          ),
          loader: "js",
        }),
      );
    },
  };
}

interface PluginAppConfig {
  appEntry: string;
  packageName: string;
  pluginVersion: string;
}

type ScannerSource = {
  base: string;
  pattern: string;
  negated: boolean;
};

function readDependencyNames(pkg: Record<string, unknown>): string[] {
  const names = new Set<string>();

  for (const field of ["dependencies", "devDependencies"] as const) {
    const dependencies = pkg[field];

    if (!isRecord(dependencies)) continue;

    for (const name of Object.keys(dependencies)) {
      names.add(name);
    }
  }

  return [...names].sort();
}

async function readPackageJson(
  filePath: string,
): Promise<Record<string, unknown>> {
  const json = await readPluginPackageJsonFile(filePath);

  if (!isRecord(json)) {
    throw new Error(`package.json must contain an object at ${filePath}`);
  }

  return json;
}

function readPluginTailwindContentPatterns(
  pkg: Record<string, unknown>,
  packageJsonPath: string,
): string[] {
  const patterns = isRecord(pkg.omnyo)
    ? pkg.omnyo.pluginTailwindContent
    : undefined;

  if (patterns === undefined) {
    return [];
  }

  if (
    !Array.isArray(patterns) ||
    !patterns.every((pattern) => typeof pattern === "string")
  ) {
    throw new Error(
      `omnyo.pluginTailwindContent must be an array of strings in ${packageJsonPath}`,
    );
  }

  return patterns;
}

async function packageJsonPathForDirectDependency(
  rootDir: string,
  packageName: string,
): Promise<string | null> {
  const packageJsonPath = join(
    rootDir,
    "node_modules",
    packageName,
    "package.json",
  );

  try {
    await stat(packageJsonPath);

    return packageJsonPath;
  } catch {
    return null;
  }
}

async function readDependencyTailwindSources(
  rootDir: string,
): Promise<ScannerSource[]> {
  const rootPackageJsonPath = join(rootDir, "package.json");
  const rootPackageJson = await readPackageJson(rootPackageJsonPath);
  const sources: ScannerSource[] = [];

  for (const packageName of readDependencyNames(rootPackageJson)) {
    const packageJsonPath = await packageJsonPathForDirectDependency(
      rootDir,
      packageName,
    );

    if (packageJsonPath === null) continue;

    const packageJson = await readPackageJson(packageJsonPath);

    const patterns = readPluginTailwindContentPatterns(
      packageJson,
      packageJsonPath,
    );

    if (patterns.length === 0) continue;
    const base = await realpath(dirname(packageJsonPath));

    for (const rawPattern of patterns) {
      const negated = rawPattern.startsWith("!");
      const pattern = negated ? rawPattern.slice(1) : rawPattern;
      sources.push({ base, pattern, negated });
    }
  }

  return sources;
}

async function readPluginAppConfig(rootDir: string): Promise<PluginAppConfig> {
  const packageJsonPath = join(rootDir, "package.json");
  const pkg = await readPackageJson(packageJsonPath);

  const manifest = await validatePluginBuildManifest(
    pkg,
    rootDir,
    packageJsonPath,
  );

  const app = manifest.omnyo.app;

  if (app === undefined) {
    throw new Error(
      `no frontend entry: ${packageJsonPath} has no "omnyo": { "app": "./app.tsx" } field (only plugins with an app entry can be built)`,
    );
  }

  const appEntry = await resolveManifestEntryFile(rootDir, app, "omnyo.app");

  return {
    appEntry,
    packageName: manifest.name,
    pluginVersion: manifest.version,
  };
}

const PLUGIN_TAILWIND_CACHE_NAMESPACE = "plugin-tailwind-v1";

const compiledThemeCache = new Map<
  string,
  Promise<Awaited<ReturnType<(typeof import("@tailwindcss/node"))["compile"]>>>
>();

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function resolvePluginTailwindCacheDir(startDir: string): string | null {
  let current = resolve(startDir);

  while (true) {
    const dotGit = join(current, ".git");

    if (existsSync(dotGit)) {
      try {
        const info = statSync(dotGit);

        if (info.isDirectory()) {
          return join(dotGit, "omnyo-cache", PLUGIN_TAILWIND_CACHE_NAMESPACE);
        }

        if (info.isFile()) {
          const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, "utf8"));

          if (match?.[1]) {
            const gitDir = resolve(current, match[1].trim());
            const commonDirFile = join(gitDir, "commondir");

            const gitCommonDir = existsSync(commonDirFile)
              ? resolve(gitDir, readFileSync(commonDirFile, "utf8").trim())
              : gitDir;

            return join(
              gitCommonDir,
              "omnyo-cache",
              PLUGIN_TAILWIND_CACHE_NAMESPACE,
            );
          }
        }
      } catch {
        return null;
      }
    }

    const parent = dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }
}

async function readTailwindToolchainVersion(
  toolchain: PluginBuildToolchain,
): Promise<string> {
  const pkgPath = join(dirname(toolchain.tailwindCssDir), "package.json");

  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      version?: unknown;
    };

    if (typeof pkg.version === "string") {
      return pkg.version;
    }
  } catch {}

  return toolchain.tailwindCssDir;
}

async function getPluginTailwindCompiler(
  rootDir: string,
  toolchain: PluginBuildToolchain,
) {
  const cacheKey = `${toolchain.tailwindNode}\0${toolchain.tailwindCssDir}`;
  let pending = compiledThemeCache.get(cacheKey);

  if (pending === undefined) {
    pending = (async () => {
      const { compile } = (await import(
        toolchain.tailwindNode
      )) as typeof import("@tailwindcss/node");

      const input = [
        `@layer theme, utilities;`,
        `@import "tailwindcss/theme.css" layer(theme);`,
        TW_ANIMATE_CSS,
        PLUGIN_THEME_CSS,
        `@layer utilities {`,
        `  @tailwind utilities;`,
        `}`,
        ``,
      ].join("\n");

      return compile(input, {
        base: rootDir,
        onDependency: () => {},
        customCssResolver: async (id) => {
          if (id !== "tailwindcss" && !id.startsWith("tailwindcss/")) {
            return undefined;
          }

          const subpath =
            id === "tailwindcss"
              ? "index.css"
              : id.slice("tailwindcss/".length);

          const candidate = join(toolchain.tailwindCssDir, subpath);

          return existsSync(candidate) ? candidate : undefined;
        },
      });
    })();
    compiledThemeCache.set(cacheKey, pending);
  }

  return pending;
}

async function scanTailwindCandidates(
  rootDir: string,
  toolchain: PluginBuildToolchain,
  dependencySources: ScannerSource[],
  bundledInputs: ReadonlySet<string>,
): Promise<string[]> {
  const { Scanner } = (await import(
    toolchain.tailwindOxide
  )) as typeof import("@tailwindcss/oxide");

  const ownScanner = new Scanner({
    sources: [
      { base: rootDir, pattern: "**/*", negated: false },
      { base: join(rootDir, "dist"), pattern: "**/*", negated: true },
      { base: join(rootDir, "node_modules"), pattern: "**/*", negated: true },
    ],
  });

  const candidates = new Set(ownScanner.scan());

  if (dependencySources.length > 0) {
    const dependencyFileIdentities = await Promise.all(
      new Scanner({ sources: dependencySources }).files.map((file) =>
        realpath(file),
      ),
    );

    const bundledDependencyFiles = [
      ...new Set(
        dependencyFileIdentities.filter((file) => bundledInputs.has(file)),
      ),
    ];

    const contents = await Promise.all(
      bundledDependencyFiles.map(async (file) => ({
        content: await readFile(file, "utf8"),
        extension: extname(file).slice(1),
      })),
    );

    for (const candidate of new Scanner({ sources: [] }).scanFiles(contents)) {
      candidates.add(candidate);
    }
  }

  return [...candidates].sort();
}

async function buildOptimizedPluginCss(args: {
  rootDir: string;
  pluginId: string;
  toolchain: PluginBuildToolchain;
  dependencySources: ScannerSource[];
  bundledInputs: ReadonlySet<string>;
  authoredCss: string;
  minify: boolean;
  cacheDir?: string | null;
}): Promise<string> {
  const sortedCandidates = await scanTailwindCandidates(
    args.rootDir,
    args.toolchain,
    args.dependencySources,
    args.bundledInputs,
  );

  const cacheDir =
    args.cacheDir !== undefined
      ? args.cacheDir
      : resolvePluginTailwindCacheDir(args.rootDir);

  const tailwindVersion = await readTailwindToolchainVersion(args.toolchain);

  const cacheKey =
    cacheDir === null
      ? null
      : sha256Hex(
          JSON.stringify({
            schema: 1,
            tailwindVersion,
            pluginThemeCss: PLUGIN_THEME_CSS,
            twAnimateCss: TW_ANIMATE_CSS,
            scopeRoots: pluginScopeRoots(args.pluginId),
            candidates: sortedCandidates,
            authoredCss: args.authoredCss,
            minify: args.minify,
          }),
        );

  const cachePath =
    cacheDir !== null && cacheKey !== null
      ? join(cacheDir, "css", `${cacheKey}.css`)
      : null;

  if (cachePath !== null) {
    try {
      return await readFile(cachePath, "utf8");
    } catch {}
  }

  const compiler = await getPluginTailwindCompiler(
    args.rootDir,
    args.toolchain,
  );

  const tailwindCss = scopePluginUtilities(
    compiler.build(sortedCandidates),
    pluginScopeRoots(args.pluginId),
  ).trimEnd();

  const { optimize } = (await import(
    args.toolchain.tailwindNode
  )) as typeof import("@tailwindcss/node");

  const css = optimize(`${tailwindCss}\n${args.authoredCss}`, {
    minify: args.minify,
  }).code;

  if (cachePath !== null) {
    await mkdir(dirname(cachePath), { recursive: true });
    const tempPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;

    try {
      await writeFile(tempPath, css);
      await rename(tempPath, cachePath);
    } catch {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  return css;
}

interface PluginAppBuildResult {
  jsPath: string;
  cssPath: string;
  metaPath: string;
}

export interface PluginAppBuildOptions {
  minify: boolean;
  cacheDir?: string | null;
}

async function bundledInputPaths(
  metafile: Metafile,
  absWorkingDir: string,
): Promise<Set<string>> {
  const paths = new Set<string>();
  await Promise.all(
    Object.keys(metafile.inputs).map(async (input) => {
      if (
        input.startsWith(`${SHIM_NAMESPACE}:`) ||
        input.startsWith(`${ZOD_LOCALE_STUB_NAMESPACE}:`) ||
        input.startsWith("(")
      ) {
        return;
      }

      paths.add(await realpath(resolve(absWorkingDir, input)));
    }),
  );

  return paths;
}

export async function buildPluginApp(
  rootDir: string,
  coreVersion: string,
  toolchain: PluginBuildToolchain,
  options: PluginAppBuildOptions = { minify: true },
): Promise<PluginAppBuildResult> {
  const { appEntry, packageName, pluginVersion } =
    await readPluginAppConfig(rootDir);

  const pluginId = derivePluginId(packageName);
  const dependencySources = await readDependencyTailwindSources(rootDir);
  const distDir = join(rootDir, "dist");
  await mkdir(distDir, { recursive: true });
  const jsPath = join(distDir, "app.js");
  const cssPath = join(distDir, "app.css");
  const metaPath = join(distDir, "app.meta.json");

  const stageDir = await mkdtemp(join(distDir, ".stage-"));

  try {
    const stagedJsPath = join(stageDir, "app.js");
    const stagedCssPath = join(stageDir, "app.css");
    const stagedMetaPath = join(stageDir, "app.meta.json");

    const bundle = await withEsbuildService(toolchain.esbuild, (esbuild) =>
      esbuild.build({
        entryPoints: [appEntry],
        outfile: stagedJsPath,
        absWorkingDir: rootDir,
        bundle: true,
        metafile: dependencySources.length > 0,
        format: "esm",
        platform: "browser",
        target: "es2022",
        minify: options.minify,
        legalComments: "none",
        jsx: "automatic",
        jsxDev: false,
        define: {
          "process.env.NODE_ENV": '"production"',
          __OMNYO_PLUGIN_ID__: JSON.stringify(pluginId),
        },
        logLevel: "error",
        plugins: [zodLocaleStubPlugin(), runtimeShimPlugin()],
      }),
    );

    let authoredCss = "";

    try {
      authoredCss = await readFile(stagedCssPath, "utf8");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") throw error;
    }

    let bundledInputs: ReadonlySet<string> = new Set();

    if (dependencySources.length > 0) {
      if (bundle.metafile === undefined) {
        throw new Error(
          "esbuild did not return the metafile required for dependency Tailwind scanning",
        );
      }

      bundledInputs = await bundledInputPaths(bundle.metafile, rootDir);
    }

    const css = await buildOptimizedPluginCss({
      rootDir,
      pluginId,
      toolchain,
      dependencySources,
      bundledInputs,
      authoredCss,
      minify: options.minify,
      cacheDir: options.cacheDir,
    });

    await writeFile(stagedCssPath, css);
    await writeFile(
      stagedMetaPath,
      JSON.stringify(
        createPluginArtifactMeta({
          packageName,
          pluginVersion,
          coreVersion: coreVersion,
        }),
        null,
        2,
      ) + "\n",
    );

    await renameIntoPlace(stagedJsPath, jsPath);
    await renameIntoPlace(stagedCssPath, cssPath);
    await renameIntoPlace(stagedMetaPath, metaPath);
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }

  return { jsPath, cssPath, metaPath };
}
