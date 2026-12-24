import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile, rm } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { Plugin, ResolvedConfig } from "vite";
import {
  atomicWriteFile,
  readPackageVersion,
  resolveGitCommonCacheDir,
} from "../../scripts/lib/build-cache.mjs";

interface SourceMapPayload {
  version: number;
  sources: string[];
  names: string[];
  mappings: string;
  file?: string;
  sourceRoot?: string;
  sourcesContent?: Array<string | null>;
  ignoreList?: number[];
}

interface CompilerTransformPayload {
  code: string;
  map: SourceMapPayload | null;
}

type CompilerOutcome =
  | { noop: true }
  | { noop: false; result: CompilerTransformPayload };

const COMPILER_INCOMPATIBLE_HOOKS = "useForm|useReactTable|useVirtualizer";

const HOOK_NAME_PATTERN = `^(?:experimental_)?((?!(?:${COMPILER_INCOMPATIBLE_HOOKS})$)use[A-Z0-9].*)$`;

const DEFAULT_INCLUDE = [/\.(?:[jt]sx?|[cm][jt]s)(?:$|\?)/];

const DEFAULT_EXCLUDE = [/[/\\]node_modules[/\\]|^\0/];

const CODE_HINT_RE = /\b[A-Z]|\buse/;

const NON_JSX_CANDIDATE_RE =
  /\b(?:experimental_)?use[A-Z0-9]|\b(?:createElement|jsxs?|jsxDEV)\b|['"]use memo['"]/;

const RESULT_KEYS = new Set(["code", "map"]);

const MAP_KEYS = new Set([
  "version",
  "sources",
  "names",
  "mappings",
  "file",
  "sourceRoot",
  "sourcesContent",
  "ignoreList",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function parseSourceMapPayload(value: unknown): SourceMapPayload | null {
  if (!isRecord(value)) return null;

  for (const key of Object.keys(value)) {
    if (!MAP_KEYS.has(key)) return null;
  }

  if (
    typeof value.version !== "number" ||
    !isStringArray(value.sources) ||
    !isStringArray(value.names) ||
    typeof value.mappings !== "string"
  ) {
    return null;
  }

  if (value.file !== undefined && typeof value.file !== "string") return null;

  if (value.sourceRoot !== undefined && typeof value.sourceRoot !== "string") {
    return null;
  }

  if (
    value.sourcesContent !== undefined &&
    (!Array.isArray(value.sourcesContent) ||
      !value.sourcesContent.every(
        (entry) => entry === null || typeof entry === "string",
      ))
  ) {
    return null;
  }

  if (
    value.ignoreList !== undefined &&
    (!Array.isArray(value.ignoreList) ||
      !value.ignoreList.every((entry) => typeof entry === "number"))
  ) {
    return null;
  }

  return {
    version: value.version,
    sources: value.sources,
    names: value.names,
    mappings: value.mappings,
    ...(value.file === undefined ? {} : { file: value.file }),
    ...(value.sourceRoot === undefined ? {} : { sourceRoot: value.sourceRoot }),
    ...(value.sourcesContent === undefined
      ? {}
      : { sourcesContent: value.sourcesContent }),
    ...(value.ignoreList === undefined ? {} : { ignoreList: value.ignoreList }),
  };
}

function parseTransformResult(value: unknown): CompilerTransformPayload | null {
  if (!isRecord(value)) return null;

  for (const key of Object.keys(value)) {
    if (!RESULT_KEYS.has(key)) return null;
  }

  if (typeof value.code !== "string") return null;

  if (value.map === null) {
    return { code: value.code, map: null };
  }

  const parsedMap = parseSourceMapPayload(value.map);

  if (parsedMap === null) return null;

  return { code: value.code, map: parsedMap };
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function needsNonJsxCheck(id: string, code: string): boolean {
  const cleanId = id.split("?", 1)[0] ?? id;

  if (cleanId.endsWith(".tsx") || cleanId.endsWith(".jsx")) {
    return true;
  }

  return NON_JSX_CANDIDATE_RE.test(code);
}

export function containsWorktreePath(
  serialized: string,
  root: string,
): boolean {
  return [root, root.replaceAll("\\", "/")].some((value) => {
    const encoded = JSON.stringify(value).slice(1, -1);

    return (
      serialized.includes(encoded) ||
      serialized.includes(JSON.stringify(encoded).slice(1, -1))
    );
  });
}

export function compilerTransformKey(
  namespace: string,
  root: string,
  id: string,
  code: string,
  moduleType: string,
  environment: string,
): string | null {
  if (!isAbsolute(id)) return null;
  const localId = relative(root, id);

  if (localId.startsWith("..") || isAbsolute(localId)) return null;

  return digest(
    JSON.stringify([namespace, localId, code, moduleType, environment]),
  );
}

export function compilerCacheNamespace(identity: {
  dependencies: Array<[string, string]>;
  node: string;
  nodeOptions: string | null;
  execArgv: string[];
  platform: NodeJS.Platform;
  arch: string;
  mode: string;
  production: boolean;
  env: Array<[string, string | undefined]>;
}): string {
  return digest(JSON.stringify({ schema: 2, ...identity }));
}

function cacheEntryPath(directory: string, key: string): string {
  return join(directory, key.slice(0, 2), key.slice(2, 4), `${key}.json`);
}

function serializeCacheEntry(outcome: CompilerOutcome): string {
  const payload = JSON.stringify(outcome);
  const sha256 = digest(payload);

  return `{"v":2,"sha256":${JSON.stringify(sha256)},"outcome":${payload}}`;
}

function parseCacheEntry(raw: string): CompilerOutcome {
  const parsed: unknown = JSON.parse(raw);

  if (
    !isRecord(parsed) ||
    parsed.v !== 2 ||
    typeof parsed.sha256 !== "string"
  ) {
    throw new Error("Invalid React Compiler cache envelope");
  }

  const outcome = parsed.outcome;

  if (!isRecord(outcome) || typeof outcome.noop !== "boolean") {
    throw new Error("Invalid React Compiler cache outcome");
  }

  const marker = ',"outcome":';
  const markerIndex = raw.indexOf(marker);

  const rawPayload =
    markerIndex >= 0 && raw.endsWith("}")
      ? raw.slice(markerIndex + marker.length, -1)
      : null;

  const checksumSource = rawPayload ?? JSON.stringify(outcome);

  if (digest(checksumSource) !== parsed.sha256) {
    const error = new Error("React Compiler cache checksum mismatch");
    Reflect.set(error, "code", "EINTEGRITY");
    throw error;
  }

  if (outcome.noop) {
    return { noop: true };
  }

  const result = parseTransformResult(outcome.result);

  if (result === null) {
    throw new Error("Invalid React Compiler cached transform payload");
  }

  return { noop: false, result };
}

interface WorkerPending {
  resolve: (outcome: CompilerOutcome) => void;
  reject: (error: Error) => void;
}

interface WorkerSlot {
  worker: Worker;
  busy: number;
  pending: Map<number, WorkerPending>;
}

class ReactCompilerWorkerPool {
  private readonly workerUrl: URL;
  private readonly maxWorkers: number;
  private readonly slots: WorkerSlot[] = [];
  private nextRequestId = 1;

  constructor(workerUrl: URL, maxWorkers: number) {
    this.workerUrl = workerUrl;
    this.maxWorkers = Math.max(1, maxWorkers);
  }

  private spawnSlot(): WorkerSlot {
    const worker = new Worker(this.workerUrl);
    worker.unref();

    const slot: WorkerSlot = {
      worker,
      busy: 0,
      pending: new Map(),
    };

    worker.on(
      "message",
      (msg: {
        reqId: number;
        ok: boolean;
        outcome?: CompilerOutcome;
        error?: {
          message: string;
          loc?: unknown;
          pos?: unknown;
          code?: unknown;
          reasonCode?: unknown;
        };
      }) => {
        const entry = slot.pending.get(msg.reqId);

        if (entry === undefined) return;
        slot.pending.delete(msg.reqId);
        slot.busy = Math.max(0, slot.busy - 1);

        if (msg.ok && msg.outcome !== undefined) {
          entry.resolve(msg.outcome);

          return;
        }

        const error = new Error(
          msg.error?.message ?? "React Compiler worker failed",
        );

        if (msg.error?.loc !== undefined)
          Reflect.set(error, "loc", msg.error.loc);

        if (msg.error?.pos !== undefined)
          Reflect.set(error, "pos", msg.error.pos);

        if (msg.error?.code !== undefined)
          Reflect.set(error, "code", msg.error.code);

        if (msg.error?.reasonCode !== undefined) {
          Reflect.set(error, "reasonCode", msg.error.reasonCode);
        }

        entry.reject(error);
      },
    );

    worker.on("error", (error) => {
      for (const entry of slot.pending.values()) entry.reject(error);
      slot.pending.clear();
      slot.busy = 0;
      const index = this.slots.indexOf(slot);

      if (index >= 0) this.slots.splice(index, 1);
    });

    this.slots.push(slot);

    return slot;
  }

  private pickSlot(): WorkerSlot {
    let best: WorkerSlot | null = null;

    for (const slot of this.slots) {
      if (best === null || slot.busy < best.busy) {
        best = slot;
      }
    }

    if (
      (best === null || best.busy > 0) &&
      this.slots.length < this.maxWorkers
    ) {
      return this.spawnSlot();
    }

    return best ?? this.spawnSlot();
  }

  run(code: string, id: string): Promise<CompilerOutcome> {
    const slot = this.pickSlot();
    const reqId = this.nextRequestId++;
    slot.busy += 1;

    return new Promise((resolvePromise, rejectPromise) => {
      slot.pending.set(reqId, {
        resolve: resolvePromise,
        reject: rejectPromise,
      });
      slot.worker.postMessage({ reqId, code, id });
    });
  }

  async close(): Promise<void> {
    const current = this.slots.splice(0);
    await Promise.all(
      current.map((slot) => slot.worker.terminate().catch(() => undefined)),
    );
  }
}

export async function cachedReactCompiler(cacheDirectory?: string): Promise<
  Plugin & {
    api: {
      compilerCache: { hits: number; misses: number };
    };
  }
> {
  const appDir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(appDir, "../..");

  const workerUrl = new URL(
    "./vite-react-compiler-worker.mjs",
    import.meta.url,
  );

  const appRequire = createRequire(new URL("./package.json", import.meta.url));

  let cache: { directory: string; namespace: string } | null = null;
  let warned = false;
  let useWorkerPool = false;
  let workerPool: ReactCompilerWorkerPool | null = null;

  let inProcessRunner:
    | ((code: string, id: string) => Promise<CompilerOutcome>)
    | null = null;

  const stats = { hits: 0, misses: 0 };

  async function runDirectBabel(
    code: string,
    id: string,
  ): Promise<CompilerOutcome> {
    if (process.env.BABEL_SHOW_CONFIG_FOR) {
      const babelRequire = createRequire(
        appRequire.resolve("@rolldown/plugin-babel"),
      );

      const babel = babelRequire("@babel/core");

      const reactCompilerPlugin = appRequire.resolve(
        "babel-plugin-react-compiler",
      );

      const loadedOptions = await babel.loadOptionsAsync({
        babelrc: false,
        configFile: false,
        plugins: [
          [
            reactCompilerPlugin,
            { environment: { hookPattern: HOOK_NAME_PATTERN } },
          ],
        ],
        parserOpts: {
          sourceType: "module",
          allowAwaitOutsideFunction: true,
        },
        overrides: [
          { test: /\.jsx(?:$|\?)/, parserOpts: { plugins: ["jsx"] } },
          {
            test: /\.[cm]?ts(?:$|\?)/,
            parserOpts: { plugins: ["typescript"] },
          },
          {
            test: /\.tsx(?:$|\?)/,
            parserOpts: { plugins: ["typescript", "jsx"] },
          },
        ],
        sourceMaps: true,
        filename: id,
      });

      const result = loadedOptions
        ? await babel.transformAsync(code, loadedOptions)
        : null;

      if (!result || typeof result.code !== "string") {
        return { noop: true };
      }

      return {
        noop: false,
        result: { code: result.code, map: result.map ?? null },
      };
    }

    if (inProcessRunner === null) {
      // INVARIANT: the closed Vite config runner rejects import(); require loads natively.
      const worker: {
        transformWithReactCompiler: (
          code: string,
          id: string,
        ) => CompilerOutcome | Promise<CompilerOutcome>;
      } = appRequire(fileURLToPath(workerUrl));

      inProcessRunner = async (sourceCode: string, sourceId: string) =>
        worker.transformWithReactCompiler(sourceCode, sourceId);
    }

    return inProcessRunner(code, id);
  }

  async function compileModule(
    code: string,
    id: string,
  ): Promise<CompilerOutcome> {
    if (useWorkerPool) {
      workerPool ??= new ReactCompilerWorkerPool(
        workerUrl,
        Math.min(8, Math.max(2, availableParallelism() - 1)),
      );

      return workerPool.run(code, id);
    }

    return runDirectBabel(code, id);
  }

  function parseErrorLoc(
    value: unknown,
  ): { column: number; file?: string; line: number } | undefined {
    if (!isRecord(value)) return undefined;

    if (typeof value.line !== "number" || typeof value.column !== "number") {
      return undefined;
    }

    return {
      line: value.line,
      column: value.column,
      ...(typeof value.file === "string" ? { file: value.file } : {}),
    };
  }

  function formatBabelError(error: unknown): {
    message: string;
    loc?: { column: number; file?: string; line: number };
    pos?: number;
    pluginCode?: string;
  } {
    const err = error instanceof Error ? error : new Error(String(error));
    const code = Reflect.get(err, "code");
    const reasonCode = Reflect.get(err, "reasonCode");
    const loc = parseErrorLoc(Reflect.get(err, "loc"));
    const rawPos = Reflect.get(err, "pos");

    return {
      message: err.message.startsWith("[BabelError]")
        ? err.message
        : `[BabelError] ${err.message}`,
      ...(loc === undefined ? {} : { loc }),
      ...(typeof rawPos === "number" ? { pos: rawPos } : {}),
      ...(code !== undefined || reasonCode !== undefined
        ? { pluginCode: `${String(code)}:${String(reasonCode)}` }
        : {}),
    };
  }

  async function closeWorkerPool(): Promise<void> {
    if (workerPool !== null) {
      const pool = workerPool;
      workerPool = null;
      await pool.close();
    }
  }

  async function resolvePackageVersion(
    specifier: string,
    req = appRequire,
  ): Promise<[string, string]> {
    return [`pkg:${specifier}`, await readPackageVersion(req, specifier)];
  }

  return {
    name: "omnyo:react-compiler",
    enforce: "pre",
    api: { compilerCache: stats },
    config() {
      return {
        optimizeDeps: {
          include: ["react/compiler-runtime"],
        },
      };
    },
    applyToEnvironment(environment) {
      return environment.config.consumer === "client";
    },
    async configResolved(config: ResolvedConfig) {
      const cacheServe = process.env.OMNYO_REACT_COMPILER_CACHE === "1";

      useWorkerPool =
        (config.command === "build" || cacheServe) && !process.env.VITEST;

      if (
        (config.command !== "build" && !process.env.VITEST && !cacheServe) ||
        process.env.ENABLE_REACT_COMPILER_TIMINGS === "1" ||
        process.env.BABEL_SHOW_CONFIG_FOR
      ) {
        return;
      }

      const directory =
        cacheDirectory ??
        resolveGitCommonCacheDir(
          root,
          "react-compiler-v2",
          resolve(config.cacheDir, "react-compiler-v2"),
        );

      const files = [
        ...new Set([
          resolve(appDir, "package.json"),
          resolve(appDir, "vite.config.ts"),
          fileURLToPath(import.meta.url),
          fileURLToPath(workerUrl),
          ...config.configFileDependencies.filter((file) => {
            const rel = relative(root, file).replaceAll("\\", "/");

            return (
              !rel.startsWith("src/") &&
              !rel.includes("/src/") &&
              !rel.startsWith("packages/") &&
              !rel.includes("/packages/")
            );
          }),
        ]),
      ].sort((a, b) => relative(root, a).localeCompare(relative(root, b)));

      const babelRequire = createRequire(
        appRequire.resolve("@rolldown/plugin-babel"),
      );

      const [fileDependencies, packageDependencies] = await Promise.all([
        Promise.all(
          files.map(async (file): Promise<[string, string]> => [
            relative(root, file),
            await readFile(file, "utf8"),
          ]),
        ),
        Promise.all([
          resolvePackageVersion("babel-plugin-react-compiler"),
          resolvePackageVersion("@rolldown/plugin-babel"),
          resolvePackageVersion("@babel/core", babelRequire),
          resolvePackageVersion("@vitejs/plugin-react"),
        ]),
      ]);

      cache = {
        directory,
        namespace: compilerCacheNamespace({
          dependencies: [...fileDependencies, ...packageDependencies],
          node: process.version,
          nodeOptions: process.env.NODE_OPTIONS ?? null,
          execArgv: process.execArgv,
          platform: process.platform,
          arch: process.arch,
          mode: config.mode,
          production: config.isProduction,
          env: Object.entries(process.env)
            .filter(([key]) => key.startsWith("BABEL_") || key === "NODE_ENV")
            .sort(),
        }),
      };
    },
    transform: {
      filter: {
        id: {
          include: DEFAULT_INCLUDE,
          exclude: DEFAULT_EXCLUDE,
        },
        code: CODE_HINT_RE,
      },
      async handler(code, id, options) {
        if (!needsNonJsxCheck(id, code)) {
          return null;
        }

        const key =
          cache &&
          compilerTransformKey(
            cache.namespace,
            root,
            id,
            code,
            options?.moduleType ?? "js",
            this.environment.name,
          );

        if (!cache || !key) {
          try {
            const outcome = await compileModule(code, id);

            return outcome.noop ? null : outcome.result;
          } catch (error) {
            this.error(formatBabelError(error));
          }
        }

        const entryFile = cacheEntryPath(cache.directory, key);

        try {
          const raw = await readFile(entryFile, "utf8");
          const outcome = parseCacheEntry(raw);
          stats.hits++;

          return outcome.noop ? null : outcome.result;
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              error.code === "ENOENT"
            )
          ) {
            try {
              await rm(entryFile, { force: true });
            } catch (removeError) {
              if (!warned) {
                this.warn(
                  `Unable to remove corrupt React Compiler cache entry: ${String(removeError)}`,
                );
                warned = true;
              }
            }
          }

          stats.misses++;

          let outcome: CompilerOutcome;

          try {
            outcome = await compileModule(code, id);
          } catch (compileError) {
            this.error(formatBabelError(compileError));
          }

          if (
            outcome.noop ||
            !containsWorktreePath(JSON.stringify(outcome.result), root)
          ) {
            try {
              await atomicWriteFile(entryFile, serializeCacheEntry(outcome));
            } catch (writeError) {
              if (!warned) {
                this.warn(
                  `Unable to cache React Compiler output: ${String(writeError)}`,
                );
                warned = true;
              }
            }
          }

          return outcome.noop ? null : outcome.result;
        }
      },
    },
    configureServer(server) {
      server.httpServer?.once("close", () => {
        void closeWorkerPool();
      });
    },
    async buildEnd() {
      await closeWorkerPool();

      if (cache && !process.env.VITEST) {
        console.info(
          `React Compiler cache: ${stats.hits} hits, ${stats.misses} misses`,
        );
      }
    },
    async closeBundle() {
      await closeWorkerPool();
    },
  };
}
