import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin, type ResolvedConfig } from "vite";
import {
  atomicWriteFile,
  mapLimit,
  readPackageVersion,
  resolveGitCommonCacheDir,
} from "../../scripts/lib/build-cache.mjs";

const VIRTUAL_WORKER_PREFIX = "\0omnyo-cached-worker:";

const WORKER_QUERY_PARAM_RE =
  /(?:^|&)(?:worker|sharedworker)(?:=[^&]*)?(?=&|$)/gu;

const URL_QUERY_PARAM_RE = /(?:^|&)url(?:=[^&]*)?(?=&|$)/gu;

interface WorkerDepRecord {
  path: string;
  mtimeMs: number;
  size: number;
  sha256: string;
}

interface WorkerFileRecord {
  fileName: string;
  blobHash: string;
  isText: boolean;
}

interface WorkerCacheMeta {
  schema: 1;
  entryFileName: string;
  deps: WorkerDepRecord[];
  files: WorkerFileRecord[];
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWorkerCacheMeta(value: unknown): WorkerCacheMeta | null {
  if (!isRecord(value)) return null;

  if (
    value.schema !== 1 ||
    typeof value.entryFileName !== "string" ||
    !Array.isArray(value.deps) ||
    !Array.isArray(value.files)
  ) {
    return null;
  }

  const deps: WorkerDepRecord[] = [];

  for (const dep of value.deps) {
    if (
      !isRecord(dep) ||
      typeof dep.path !== "string" ||
      typeof dep.mtimeMs !== "number" ||
      typeof dep.size !== "number" ||
      typeof dep.sha256 !== "string"
    ) {
      return null;
    }

    deps.push({
      path: dep.path,
      mtimeMs: dep.mtimeMs,
      size: dep.size,
      sha256: dep.sha256,
    });
  }

  const files: WorkerFileRecord[] = [];

  for (const file of value.files) {
    if (
      !isRecord(file) ||
      typeof file.fileName !== "string" ||
      typeof file.blobHash !== "string" ||
      typeof file.isText !== "boolean"
    ) {
      return null;
    }

    files.push({
      fileName: file.fileName,
      blobHash: file.blobHash,
      isText: file.isText,
    });
  }

  return {
    schema: 1,
    entryFileName: value.entryFileName,
    deps,
    files,
  };
}

function stripWorkerUrlQuery(source: string): string | null {
  const queryStart = source.indexOf("?");

  if (queryStart < 0) return null;

  const basePath = source.slice(0, queryStart);
  const rawQuery = source.slice(queryStart + 1);
  const params = rawQuery.split("&").filter(Boolean);

  const hasWorker = params.some((part) =>
    /^(?:worker|sharedworker)(?:=|$)/u.test(part),
  );

  const hasUrl = params.some((part) => /^url(?:=|$)/u.test(part));
  const hasInline = params.some((part) => /^inline(?:=|$)/u.test(part));

  if (!hasWorker || !hasUrl || hasInline) {
    return null;
  }

  const remaining = rawQuery
    .replace(WORKER_QUERY_PARAM_RE, "")
    .replace(URL_QUERY_PARAM_RE, "")
    .replace(/^&+|&+$/gu, "")
    .replace(/&{2,}/gu, "&");

  return remaining.length > 0 ? `${basePath}?${remaining}` : basePath;
}

function isTextAssetFileName(fileName: string): boolean {
  return (
    fileName.endsWith(".js") ||
    fileName.endsWith(".mjs") ||
    fileName.endsWith(".css") ||
    fileName.endsWith(".map") ||
    fileName.endsWith(".json")
  );
}

function resolveWorkerEntryFileNames(config: ResolvedConfig): string {
  const output = config.worker.rolldownOptions?.output;
  const firstOutput = Array.isArray(output) ? output[0] : output;
  const entryFileNames = firstOutput?.entryFileNames;

  return typeof entryFileNames === "string"
    ? entryFileNames
    : "assets/[name]-[hash].js";
}

export function cachedWorkerBundles(cacheDirectory?: string): Plugin {
  const selfPath = fileURLToPath(import.meta.url);
  const appRequire = createRequire(new URL("./package.json", import.meta.url));
  const repoRoot = resolve(dirname(selfPath), "../..");

  let resolvedConfig: ResolvedConfig | null = null;
  let cacheDir = "";
  let toolchainVersion = "";

  async function computeToolchainVersion(): Promise<string> {
    const viteRequire = createRequire(appRequire.resolve("vite"));

    const [selfCode, viteVersion, rolldownVersion] = await Promise.all([
      readFile(selfPath, "utf8"),
      readPackageVersion(appRequire, "vite"),
      readPackageVersion(viteRequire, "rolldown"),
    ]);

    return sha256Hex(
      [selfCode, `vite:${viteVersion}`, `rolldown:${rolldownVersion}`].join(
        "\0",
      ),
    );
  }

  return {
    name: "omnyo:worker-cache",
    apply: "build",
    enforce: "pre",
    async configResolved(config) {
      resolvedConfig = config;
      toolchainVersion = await computeToolchainVersion();
      cacheDir =
        cacheDirectory ??
        resolveGitCommonCacheDir(
          repoRoot,
          "vite-workers-v1",
          resolve(config.cacheDir, "vite-workers-v1"),
        );
    },
    resolveId: {
      filter: {
        id: /[?&](?:worker|sharedworker)\b/,
      },
      async handler(source, importer, options) {
        const cleanSource = stripWorkerUrlQuery(source);

        if (cleanSource === null) return null;

        const resolved = await this.resolve(cleanSource, importer, {
          ...options,
          skipSelf: true,
        });

        if (resolved === null) return null;

        return `${VIRTUAL_WORKER_PREFIX}${resolved.id}`;
      },
    },
    load: {
      filter: {
        id: /^\0omnyo-cached-worker:/,
      },
      async handler(id) {
        if (!id.startsWith(VIRTUAL_WORKER_PREFIX) || resolvedConfig === null) {
          return null;
        }

        const entryId = id.slice(VIRTUAL_WORKER_PREFIX.length);
        const cleanEntryPath = entryId.split("?", 1)[0] ?? entryId;

        const entryInsideRepo = !relative(repoRoot, cleanEntryPath).startsWith(
          "..",
        );

        const baseRoot = entryInsideRepo ? repoRoot : resolvedConfig.root;

        const workerEntryFileNames =
          resolveWorkerEntryFileNames(resolvedConfig);

        const metaKey = sha256Hex(
          JSON.stringify({
            schema: 1,
            toolchainVersion,
            entry: relative(baseRoot, entryId).replaceAll("\\", "/"),
            base: resolvedConfig.base,
            mode: resolvedConfig.mode,
            sourcemap: resolvedConfig.build.sourcemap,
            minify: resolvedConfig.build.minify,
            workerEntryFileNames,
          }),
        );

        const metaPath = join(cacheDir, "meta", `${metaKey}.json`);

        try {
          const rawMeta = await readFile(metaPath, "utf8");
          const parsed: unknown = JSON.parse(rawMeta);
          const meta = parseWorkerCacheMeta(parsed);

          if (meta !== null) {
            let needsMetaRefresh = false;

            const depsOk = (
              await mapLimit(meta.deps, 32, async (dep, index) => {
                const absDep = isAbsolute(dep.path)
                  ? dep.path
                  : resolve(baseRoot, dep.path);

                try {
                  const info = await stat(absDep);

                  if (info.mtimeMs === dep.mtimeMs && info.size === dep.size) {
                    return { index, absDep, record: dep };
                  }

                  const bytes = await readFile(absDep);

                  if (sha256Hex(bytes) !== dep.sha256) {
                    return null;
                  }

                  needsMetaRefresh = true;

                  return {
                    index,
                    absDep,
                    record: {
                      ...dep,
                      mtimeMs: info.mtimeMs,
                      size: info.size,
                    },
                  };
                } catch {
                  return null;
                }
              })
            ).filter(
              (
                value,
              ): value is {
                index: number;
                absDep: string;
                record: WorkerDepRecord;
              } => value !== null,
            );

            if (depsOk.length === meta.deps.length) {
              if (needsMetaRefresh) {
                for (const entry of depsOk) {
                  meta.deps[entry.index] = entry.record;
                }

                await atomicWriteFile(metaPath, JSON.stringify(meta)).catch(
                  () => undefined,
                );
              }

              const blobs = await mapLimit(meta.files, 16, async (file) => {
                const raw = await readFile(
                  join(cacheDir, "blobs", file.blobHash),
                );

                if (sha256Hex(raw) !== file.blobHash) {
                  throw new Error("Worker cache blob integrity mismatch");
                }

                return {
                  fileName: file.fileName,
                  source: file.isText ? raw.toString("utf8") : raw,
                };
              });

              for (const entry of depsOk) {
                this.addWatchFile(entry.absDep);
              }

              for (const blob of blobs) {
                this.emitFile({
                  type: "asset",
                  fileName: blob.fileName,
                  source: blob.source,
                });
              }

              return `export default ${JSON.stringify(`${resolvedConfig.base}${meta.entryFileName}`)};`;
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

        const workerResult = await build({
          configFile: false,
          root: resolvedConfig.root,
          base: resolvedConfig.base,
          mode: resolvedConfig.mode,
          logLevel: "silent",
          resolve: {
            conditions: resolvedConfig.resolve.conditions,
            alias: resolvedConfig.resolve.alias,
            dedupe: resolvedConfig.resolve.dedupe,
          },
          build: {
            write: false,
            sourcemap: resolvedConfig.build.sourcemap,
            minify: resolvedConfig.build.minify,
            reportCompressedSize: false,
            rolldownOptions: {
              input: cleanEntryPath,
              preserveEntrySignatures: false,
              output: {
                format: "es",
                entryFileNames: workerEntryFileNames,

                chunkFileNames: "assets/worker-[hash].js",
              },
            },
          },
        });

        if (Array.isArray(workerResult) || !("output" in workerResult)) {
          throw new Error(
            `Expected single worker output for ${cleanEntryPath}`,
          );
        }

        let entryFileName: string | null = null;
        const depIds = new Set<string>([cleanEntryPath]);

        const emittedFiles: Array<{
          fileName: string;
          source: string | Uint8Array;
          isText: boolean;
        }> = [];

        for (const item of workerResult.output) {
          if (item.type === "chunk") {
            if (item.isEntry) {
              entryFileName = item.fileName;
            }

            for (const moduleId of Object.keys(item.modules)) {
              const cleanModule = moduleId.split("?", 1)[0] ?? moduleId;

              if (cleanModule.startsWith("\0") || !isAbsolute(cleanModule)) {
                continue;
              }

              depIds.add(cleanModule);
            }

            emittedFiles.push({
              fileName: item.fileName,
              source: item.code,
              isText: true,
            });
          } else {
            const isText = isTextAssetFileName(item.fileName);

            const source =
              isText && typeof item.source !== "string"
                ? Buffer.from(item.source).toString("utf8")
                : item.source;

            emittedFiles.push({
              fileName: item.fileName,
              source,
              isText,
            });
          }
        }

        if (entryFileName === null) {
          throw new Error(
            `Worker build emitted no entry for ${cleanEntryPath}`,
          );
        }

        const deps = (
          await mapLimit([...depIds].sort(), 32, async (absDep) => {
            try {
              const info = await stat(absDep);

              if (!info.isFile()) return null;
              const bytes = await readFile(absDep);

              return {
                path: relative(baseRoot, absDep).replaceAll("\\", "/"),
                mtimeMs: info.mtimeMs,
                size: info.size,
                sha256: sha256Hex(bytes),
                absDep,
              };
            } catch {
              return null;
            }
          })
        ).filter(
          (entry): entry is WorkerDepRecord & { absDep: string } =>
            entry !== null,
        );

        await mkdir(join(cacheDir, "blobs"), { recursive: true });

        const cachedFileRecords: WorkerFileRecord[] = await mapLimit(
          emittedFiles,
          16,
          async (file) => {
            const bytes =
              typeof file.source === "string"
                ? Buffer.from(file.source, "utf8")
                : file.source;

            const blobHash = sha256Hex(bytes);

            await atomicWriteFile(join(cacheDir, "blobs", blobHash), bytes);

            return {
              fileName: file.fileName,
              blobHash,
              isText: file.isText,
            };
          },
        );

        const nextMeta: WorkerCacheMeta = {
          schema: 1,
          entryFileName,
          deps: deps.map(({ path, mtimeMs, size, sha256 }) => ({
            path,
            mtimeMs,
            size,
            sha256,
          })),
          files: cachedFileRecords,
        };

        await atomicWriteFile(metaPath, JSON.stringify(nextMeta));

        for (const dep of deps) {
          this.addWatchFile(dep.absDep);
        }

        for (const file of emittedFiles) {
          this.emitFile({
            type: "asset",
            fileName: file.fileName,
            source: file.source,
          });
        }

        return `export default ${JSON.stringify(`${resolvedConfig.base}${entryFileName}`)};`;
      },
    },
  };
}
