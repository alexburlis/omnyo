import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import {
  dirname,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import picomatch from "picomatch";
import type { Plugin, ResolvedConfig } from "vite";
import {
  atomicWriteFile,
  mapLimit,
  readPackageVersion,
  resolveGitCommonCacheDir,
} from "../../scripts/lib/build-cache.mjs";

const TAILWIND_CSS_DIRECTIVE_RE =
  /@(?:import|apply|theme|utility|custom-variant|source|tailwind|reference|config|plugin|variant)\b/;

const TAILWIND_FILE_EXTENSIONS = new Set([
  ".aspx",
  ".astro",
  ".cjs",
  ".css",
  ".cts",
  ".eex",
  ".erb",
  ".gjs",
  ".gts",
  ".haml",
  ".handlebars",
  ".hbs",
  ".heex",
  ".html",
  ".jade",
  ".js",
  ".json",
  ".jsx",
  ".liquid",
  ".md",
  ".mdx",
  ".mjs",
  ".mts",
  ".mustache",
  ".njk",
  ".nunjucks",
  ".php",
  ".pug",
  ".py",
  ".razor",
  ".rb",
  ".rhtml",
  ".rs",
  ".slim",
  ".svelte",
  ".svg",
  ".tpl",
  ".ts",
  ".tsx",
  ".twig",
  ".vue",
  ".webmanifest",
]);

const SKIP_SCAN_DIR_NAMES = new Set([
  ".git",
  ".sourcemaps",
  ".turbo",
  "dist",
  "node_modules",
]);

const SKIP_SCAN_FILE_NAMES = new Set([
  "bundle-stats.json",
  "tsconfig.tsbuildinfo",
]);

const SOURCE_NOT_RE = /@source\s+not\s+["']([^"']+)["']\s*;/gu;

interface ScannedFileRecord {
  mtimeMs: number;
  size: number;
  sha256: string;
}

interface TailwindCacheMeta {
  schema: 1;
  toolchainHash: string;
  minify: boolean;
  entryCodeSha256: string;
  cssDeps: Array<[string, ScannedFileRecord]>;
  extraFiles: Array<[string, ScannedFileRecord]>;
  scanRoots: string[];
  excludedMatchers: string[];
  scannedFiles: Record<string, ScannedFileRecord>;
  outputHash: string;
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseScannedFileRecord(value: unknown): ScannedFileRecord | null {
  if (!isRecord(value)) return null;

  if (
    typeof value.mtimeMs !== "number" ||
    typeof value.size !== "number" ||
    typeof value.sha256 !== "string"
  ) {
    return null;
  }

  return {
    mtimeMs: value.mtimeMs,
    size: value.size,
    sha256: value.sha256,
  };
}

function parseFileTuples(
  value: unknown,
): Array<[string, ScannedFileRecord]> | null {
  if (!Array.isArray(value)) return null;

  const tuples: Array<[string, ScannedFileRecord]> = [];

  for (const item of value) {
    if (
      !Array.isArray(item) ||
      item.length !== 2 ||
      typeof item[0] !== "string"
    ) {
      return null;
    }

    const record = parseScannedFileRecord(item[1]);

    if (record === null) return null;

    tuples.push([item[0], record]);
  }

  return tuples;
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    return null;
  }

  return [...value];
}

function parseTailwindCacheMeta(
  value: unknown,
  expectedToolchainHash: string,
  expectedMinify: boolean,
  expectedEntryCodeSha256: string,
): TailwindCacheMeta | null {
  if (!isRecord(value)) return null;

  if (
    value.schema !== 1 ||
    value.toolchainHash !== expectedToolchainHash ||
    value.minify !== expectedMinify ||
    value.entryCodeSha256 !== expectedEntryCodeSha256 ||
    typeof value.outputHash !== "string" ||
    !isRecord(value.scannedFiles)
  ) {
    return null;
  }

  const cssDeps = parseFileTuples(value.cssDeps);
  const extraFiles = parseFileTuples(value.extraFiles);
  const scanRoots = parseStringArray(value.scanRoots);
  const excludedMatchers = parseStringArray(value.excludedMatchers);

  if (
    cssDeps === null ||
    extraFiles === null ||
    scanRoots === null ||
    excludedMatchers === null
  ) {
    return null;
  }

  const scannedFiles: Record<string, ScannedFileRecord> = {};

  for (const [key, rawRecord] of Object.entries(value.scannedFiles)) {
    const parsedRecord = parseScannedFileRecord(rawRecord);

    if (parsedRecord === null) return null;

    scannedFiles[key] = parsedRecord;
  }

  return {
    schema: 1,
    toolchainHash: expectedToolchainHash,
    minify: expectedMinify,
    entryCodeSha256: expectedEntryCodeSha256,
    cssDeps,
    extraFiles,
    scanRoots,
    excludedMatchers,
    scannedFiles,
    outputHash: value.outputHash,
  };
}

function minimalRoots(dirs: readonly string[]): string[] {
  const unique = [...new Set(dirs.map((dir) => resolve(dir)))].sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  );

  const kept: string[] = [];

  for (const dir of unique) {
    if (
      kept.some(
        (ancestor) => dir === ancestor || dir.startsWith(ancestor + "/"),
      )
    ) {
      continue;
    }

    kept.push(dir);
  }

  return kept;
}

function extractExclusionMatchers(
  cssFiles: ReadonlyArray<{ path: string; content: string }>,
): Array<(absPath: string) => boolean> {
  const matchers: Array<(absPath: string) => boolean> = [];

  for (const file of cssFiles) {
    const baseDir = dirname(file.path);

    for (const match of file.content.matchAll(SOURCE_NOT_RE)) {
      const pattern = match[1];

      if (!pattern) continue;
      const absPattern = resolve(baseDir, pattern).replaceAll("\\", "/");
      const globMatch = picomatch(absPattern, { dot: true });

      const dirPrefix = absPattern.includes("*")
        ? null
        : absPattern.endsWith("/")
          ? absPattern
          : `${absPattern}/`;

      matchers.push(
        (absPath) =>
          globMatch(absPath) ||
          (dirPrefix !== null &&
            (absPath === absPattern || absPath.startsWith(dirPrefix))),
      );
    }
  }

  return matchers;
}

async function walkScanRoots(
  scanRoots: readonly string[],
  isExcluded: (absPath: string) => boolean,
): Promise<Map<string, { mtimeMs: number; size: number }>> {
  const found = new Map<string, { mtimeMs: number; size: number }>();

  async function visit(dir: string): Promise<void> {
    let entries;

    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const subdirs: string[] = [];
    const files: Array<{ fullPath: string; normalized: string }> = [];

    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      const normalized = fullPath.replaceAll("\\", "/");

      if (entry.isDirectory()) {
        if (!SKIP_SCAN_DIR_NAMES.has(entry.name) && !isExcluded(normalized)) {
          subdirs.push(fullPath);
        }
      } else if (
        entry.isFile() &&
        !SKIP_SCAN_FILE_NAMES.has(entry.name) &&
        TAILWIND_FILE_EXTENSIONS.has(extname(entry.name)) &&
        !isExcluded(normalized)
      ) {
        files.push({ fullPath, normalized });
      }
    }

    await Promise.all([
      ...subdirs.map((subdir) => visit(subdir)),
      mapLimit(files, 64, async ({ fullPath, normalized }) => {
        try {
          const fileStat = await stat(fullPath);
          found.set(normalized, {
            mtimeMs: fileStat.mtimeMs,
            size: fileStat.size,
          });
        } catch {}
      }),
    ]);
  }

  await Promise.all(scanRoots.map((root) => visit(root)));

  return found;
}

async function statAndHashFile(
  filePath: string,
  previous?: ScannedFileRecord,
): Promise<ScannedFileRecord | null> {
  try {
    const info = await stat(filePath);

    if (
      previous !== undefined &&
      info.mtimeMs === previous.mtimeMs &&
      info.size === previous.size
    ) {
      return previous;
    }

    const bytes = await readFile(filePath);

    return {
      mtimeMs: info.mtimeMs,
      size: info.size,
      sha256: sha256Hex(bytes),
    };
  } catch {
    return null;
  }
}

export function cachedTailwind(
  tailwindPlugins: Plugin[],
  cacheDirectory?: string,
): Plugin[] {
  const selfPath = fileURLToPath(import.meta.url);
  const appRequire = createRequire(new URL("./package.json", import.meta.url));
  const repoRoot = resolve(dirname(selfPath), "../..");

  let appRoot = "";
  let cacheDir = "";
  let isMinify = true;
  let toolchainHash = "";

  async function resolveToolchainHash(): Promise<string> {
    const versions: string[] = [await readFile(selfPath, "utf8")];

    for (const pkgName of [
      "tailwindcss",
      "@tailwindcss/vite",
      "tw-animate-css",
    ]) {
      const version = await readPackageVersion(appRequire, pkgName);
      versions.push(`${pkgName}:${version}`);
    }

    return sha256Hex(versions.join("\0"));
  }

  return tailwindPlugins.map((plugin) => {
    if (plugin.name !== "@tailwindcss/vite:generate:build") {
      return plugin;
    }

    const originalTransform = plugin.transform;

    if (
      !originalTransform ||
      typeof originalTransform === "function" ||
      typeof originalTransform.handler !== "function"
    ) {
      return plugin;
    }

    const originalHandler = originalTransform.handler;

    return {
      ...plugin,
      async configResolved(config: ResolvedConfig) {
        if (
          "configResolved" in plugin &&
          typeof plugin.configResolved === "function"
        ) {
          await plugin.configResolved.call(this, config);
        }

        appRoot = config.root;
        isMinify = config.build.cssMinify !== false;
        toolchainHash = await resolveToolchainHash();
        cacheDir =
          cacheDirectory ??
          resolveGitCommonCacheDir(
            repoRoot,
            "tailwind-css-v1",
            resolve(config.cacheDir, "tailwind-css-v1"),
          );
      },
      transform: {
        ...originalTransform,
        async handler(code, id, options) {
          if (!TAILWIND_CSS_DIRECTIVE_RE.test(code)) {
            return null;
          }

          if (!cacheDir) {
            const uncached = await originalHandler.call(
              this,
              code,
              id,
              options,
            );

            if (typeof uncached === "string") {
              return { code: uncached, map: { mappings: "" } };
            }

            if (
              uncached !== null &&
              typeof uncached === "object" &&
              "code" in uncached &&
              uncached.map === undefined
            ) {
              return { ...uncached, map: { mappings: "" } };
            }

            return uncached;
          }

          const cleanId = (id.split("?", 1)[0] ?? id).replaceAll("\\", "/");

          const relAppRoot = relative(repoRoot, appRoot).replaceAll("\\", "/");

          const stableAppScope =
            relAppRoot !== "" && !relAppRoot.startsWith("..")
              ? relAppRoot
              : appRoot;

          const entryKey = sha256Hex(
            `${stableAppScope}\0${relative(appRoot, cleanId).replaceAll("\\", "/")}\0${isMinify ? "1" : "0"}`,
          );

          const metaPath = join(cacheDir, "meta", `${entryKey}.json`);
          const entryCodeSha256 = sha256Hex(code);

          let previousScannedFiles: Record<string, ScannedFileRecord> | null =
            null;

          try {
            const rawMeta = await readFile(metaPath, "utf8");
            const meta: unknown = JSON.parse(rawMeta);

            if (
              isRecord(meta) &&
              meta.schema === 1 &&
              isRecord(meta.scannedFiles)
            ) {
              const parsed: Record<string, ScannedFileRecord> = {};

              for (const [key, entry] of Object.entries(meta.scannedFiles)) {
                const rec = parseScannedFileRecord(entry);

                if (rec !== null) {
                  parsed[key] = rec;
                }
              }

              previousScannedFiles = parsed;
            }

            const typedMeta = parseTailwindCacheMeta(
              meta,
              toolchainHash,
              isMinify,
              entryCodeSha256,
            );

            if (typedMeta !== null) {
              previousScannedFiles = typedMeta.scannedFiles;

              const [cssDepEntries, extraFileEntries] = await Promise.all([
                Promise.all(
                  typedMeta.cssDeps.map(async ([relDep, prev]) => {
                    const absDep = resolve(appRoot, relDep);
                    const current = await statAndHashFile(absDep, prev);

                    return {
                      absDep,
                      relDep,
                      prev,
                      current,
                      matches:
                        current !== null && current.sha256 === prev.sha256,
                    };
                  }),
                ),
                mapLimit(typedMeta.extraFiles, 32, async ([relDep, prev]) => {
                  const absDep = resolve(appRoot, relDep);
                  const current = await statAndHashFile(absDep, prev);

                  return {
                    absDep,
                    relDep,
                    prev,
                    current,
                    matches: current !== null && current.sha256 === prev.sha256,
                  };
                }),
              ]);

              if (
                cssDepEntries.every((entry) => entry.matches) &&
                extraFileEntries.every((entry) => entry.matches)
              ) {
                const excludeFns = typedMeta.excludedMatchers.map((raw) => {
                  const absPattern = resolve(appRoot, raw).replaceAll(
                    "\\",
                    "/",
                  );

                  const globMatch = picomatch(absPattern, { dot: true });

                  const dirPrefix = absPattern.includes("*")
                    ? null
                    : absPattern.endsWith("/")
                      ? absPattern
                      : `${absPattern}/`;

                  return (absPath: string) =>
                    globMatch(absPath) ||
                    (dirPrefix !== null &&
                      (absPath === absPattern ||
                        absPath.startsWith(dirPrefix)));
                });

                const currentWalk = await walkScanRoots(
                  typedMeta.scanRoots.map((relRoot) =>
                    resolve(appRoot, relRoot),
                  ),
                  (absPath) => excludeFns.some((fn) => fn(absPath)),
                );

                const expectedKeys = Object.keys(typedMeta.scannedFiles);

                if (currentWalk.size === expectedKeys.length) {
                  const toHash: Array<{
                    absPath: string;
                    relKey: string;
                    mtimeMs: number;
                    size: number;
                    prev: ScannedFileRecord;
                  }> = [];

                  let mismatch = false;

                  for (const [absPath, info] of currentWalk) {
                    const relKey = relative(appRoot, absPath).replaceAll(
                      "\\",
                      "/",
                    );

                    const prev = typedMeta.scannedFiles[relKey];

                    if (prev === undefined) {
                      mismatch = true;
                      break;
                    }

                    if (
                      info.mtimeMs !== prev.mtimeMs ||
                      info.size !== prev.size
                    ) {
                      toHash.push({
                        absPath,
                        relKey,
                        mtimeMs: info.mtimeMs,
                        size: info.size,
                        prev,
                      });
                    }
                  }

                  if (!mismatch && toHash.length > 0) {
                    const checked = await mapLimit(
                      toHash,
                      64,
                      async ({ absPath, relKey, mtimeMs, size, prev }) => {
                        const bytes = await readFile(absPath).catch(() => null);

                        return {
                          relKey,
                          mtimeMs,
                          size,
                          sha256: prev.sha256,
                          ok:
                            bytes !== null && sha256Hex(bytes) === prev.sha256,
                        };
                      },
                    );

                    if (checked.some((item) => !item.ok)) {
                      mismatch = true;
                    } else {
                      for (const item of checked) {
                        typedMeta.scannedFiles[item.relKey] = {
                          mtimeMs: item.mtimeMs,
                          size: item.size,
                          sha256: item.sha256,
                        };
                      }
                    }
                  }

                  if (!mismatch) {
                    const cssOutPath = join(
                      cacheDir,
                      "css",
                      `${typedMeta.outputHash}.css`,
                    );

                    const cachedCss = await readFile(cssOutPath, "utf8");

                    let metadataNeedsRefresh = toHash.length > 0;

                    for (let i = 0; i < cssDepEntries.length; i += 1) {
                      const entry = cssDepEntries[i];

                      if (
                        entry.current !== null &&
                        (entry.current.mtimeMs !== entry.prev.mtimeMs ||
                          entry.current.size !== entry.prev.size)
                      ) {
                        typedMeta.cssDeps[i] = [entry.relDep, entry.current];
                        metadataNeedsRefresh = true;
                      }
                    }

                    for (let i = 0; i < extraFileEntries.length; i += 1) {
                      const entry = extraFileEntries[i];

                      if (
                        entry.current !== null &&
                        (entry.current.mtimeMs !== entry.prev.mtimeMs ||
                          entry.current.size !== entry.prev.size)
                      ) {
                        typedMeta.extraFiles[i] = [entry.relDep, entry.current];
                        metadataNeedsRefresh = true;
                      }
                    }

                    if (metadataNeedsRefresh) {
                      await atomicWriteFile(
                        metaPath,
                        JSON.stringify(typedMeta),
                      ).catch(() => undefined);
                    }

                    for (const dep of cssDepEntries) {
                      this.addWatchFile(dep.absDep);
                    }

                    for (const extra of extraFileEntries) {
                      this.addWatchFile(extra.absDep);
                    }

                    for (const absPath of currentWalk.keys()) {
                      this.addWatchFile(absPath);
                    }

                    return {
                      code: cachedCss,
                      map: { mappings: "" },
                    };
                  }
                }
              }
            }
          } catch (error) {
            if (
              !(
                error instanceof Error &&
                "code" in error &&
                error.code === "ENOENT"
              )
            ) {
              await rm(metaPath, { force: true }).catch(() => undefined);
            }
          }

          const watched = new Set<string>();

          const proxyContext = new Proxy(this, {
            get(target, prop, receiver) {
              if (prop === "addWatchFile") {
                return (file: string) => {
                  watched.add(file);

                  return target.addWatchFile(file);
                };
              }

              const value: unknown = Reflect.get(target, prop, receiver);

              return typeof value === "function" ? value.bind(target) : value;
            },
          });

          const rawResult = await originalHandler.call(
            proxyContext,
            code,
            id,
            options,
          );

          if (rawResult === null || rawResult === undefined) {
            return null;
          }

          const compiledCode =
            typeof rawResult === "string"
              ? rawResult
              : typeof rawResult === "object" && "code" in rawResult
                ? rawResult.code
                : null;

          if (typeof compiledCode !== "string") {
            return rawResult;
          }

          const resultObject =
            typeof rawResult === "string"
              ? { code: compiledCode, map: { mappings: "" } }
              : rawResult.map === undefined
                ? { ...rawResult, map: { mappings: "" } }
                : rawResult;

          if (compiledCode === code) {
            return null;
          }

          const globBaseDirs: string[] = [];
          const cssDepPaths = new Set<string>([cleanId]);
          const nonGlobFiles: string[] = [];

          for (const watchItem of watched) {
            if (watchItem.includes("*")) {
              const starIndex = watchItem.indexOf("*");
              const dirPart = watchItem.slice(0, starIndex);

              const resolvedDir = resolve(
                appRoot,
                dirPart.endsWith("/") ? dirPart.slice(0, -1) : dirPart,
              );

              if (!resolvedDir.includes("/node_modules/")) {
                globBaseDirs.push(resolvedDir);
              }

              continue;
            }

            const absPath = (
              isAbsolute(watchItem) ? watchItem : resolve(appRoot, watchItem)
            ).replaceAll("\\", "/");

            if (absPath.endsWith(".css")) {
              cssDepPaths.add(absPath);
            } else {
              nonGlobFiles.push(absPath);
            }
          }

          const scanRoots = minimalRoots(
            globBaseDirs.length > 0 ? globBaseDirs : [appRoot],
          );

          const cssDepRecords = await mapLimit(
            [...cssDepPaths].sort(),
            16,
            async (absDep) => {
              const info = await stat(absDep);
              const content = await readFile(absDep, "utf8");

              return {
                absDep,
                relDep: relative(appRoot, absDep).replaceAll("\\", "/"),
                content,
                record: {
                  mtimeMs: info.mtimeMs,
                  size: info.size,
                  sha256: sha256Hex(content),
                },
              };
            },
          );

          const excludedPatterns: string[] = [];

          for (const dep of cssDepRecords) {
            const depDir = dirname(dep.absDep);

            for (const match of dep.content.matchAll(SOURCE_NOT_RE)) {
              const pattern = match[1];

              if (pattern) {
                excludedPatterns.push(
                  relative(appRoot, resolve(depDir, pattern)).replaceAll(
                    "\\",
                    "/",
                  ),
                );
              }
            }
          }

          const excludeFns = extractExclusionMatchers(
            cssDepRecords.map((dep) => ({
              path: dep.absDep,
              content: dep.content,
            })),
          );

          const walkedFiles = await walkScanRoots(scanRoots, (absPath) =>
            excludeFns.some((fn) => fn(absPath)),
          );

          const extraFilePaths = [...new Set(nonGlobFiles)]
            .filter((file) => !walkedFiles.has(file) && existsSync(file))
            .sort();

          const [scannedEntries, extraEntries] = await Promise.all([
            mapLimit(
              [...walkedFiles.entries()],
              64,
              async ([absPath, info]): Promise<
                [string, ScannedFileRecord] | null
              > => {
                const relKey = relative(appRoot, absPath).replaceAll("\\", "/");

                const prev =
                  previousScannedFiles !== null &&
                  Object.hasOwn(previousScannedFiles, relKey)
                    ? previousScannedFiles[relKey]
                    : undefined;

                if (
                  prev !== undefined &&
                  prev.mtimeMs === info.mtimeMs &&
                  prev.size === info.size
                ) {
                  return [relKey, prev];
                }

                const bytes = await readFile(absPath).catch(() => null);

                if (bytes === null) return null;

                return [
                  relKey,
                  {
                    mtimeMs: info.mtimeMs,
                    size: info.size,
                    sha256: sha256Hex(bytes),
                  },
                ];
              },
            ),
            mapLimit(
              extraFilePaths,
              32,
              async (absPath): Promise<[string, ScannedFileRecord] | null> => {
                const record = await statAndHashFile(absPath);

                if (record === null) return null;

                return [
                  relative(appRoot, absPath).replaceAll("\\", "/"),
                  record,
                ];
              },
            ),
          ]);

          const scannedFiles: Record<string, ScannedFileRecord> = {};

          for (const entry of scannedEntries) {
            if (entry !== null) {
              scannedFiles[entry[0]] = entry[1];
            }
          }

          const extraFiles: Array<[string, ScannedFileRecord]> = [];

          for (const entry of extraEntries) {
            if (entry !== null) {
              extraFiles.push(entry);
            }
          }

          const outputHash = sha256Hex(compiledCode);
          await mkdir(join(cacheDir, "css"), { recursive: true });
          await atomicWriteFile(
            join(cacheDir, "css", `${outputHash}.css`),
            compiledCode,
          );

          const nextMeta: TailwindCacheMeta = {
            schema: 1,
            toolchainHash,
            minify: isMinify,
            entryCodeSha256,
            cssDeps: cssDepRecords.map((dep) => [dep.relDep, dep.record]),
            extraFiles,
            scanRoots: scanRoots.map((dir) =>
              relative(appRoot, dir).replaceAll("\\", "/"),
            ),
            excludedMatchers: [...new Set(excludedPatterns)].sort(),
            scannedFiles,
            outputHash,
          };

          await atomicWriteFile(metaPath, JSON.stringify(nextMeta));

          return resultObject;
        },
      },
    };
  });
}
