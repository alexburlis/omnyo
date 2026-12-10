import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shuffle } from "@vitest/utils/helpers";
import { mergeConfig, type ViteUserConfig } from "vitest/config";
import type { Plugin } from "vite";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const GLOBAL_OBJECT = String.raw`(?:window|globalThis|global|document|navigator|process|[A-Z][\w$]*\.prototype)`;

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "await",
  "yield",
  "in",
  "of",
  "instanceof",
  "new",
  "else",
  "do",
]);

function isIdentChar(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

/**
 * Strip comments, quoted string literals, regex literals, and static template
 * chunks (while preserving `${...}` template expressions) so comment/string
 * examples of `process.env =` or `vi.useFakeTimers(` do not falsely force
 * isolated worker forks.
 */
function stripCommentsAndLiterals(source: string): string {
  const out: string[] = [];
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;
  let canStartRegex = true;
  let lastWord = "";
  let i = 0;
  const len = source.length;

  const pushSpaces = (from: number, to: number) => {
    for (let k = from; k < to; k += 1) {
      out.push(source[k] === "\n" ? "\n" : " ");
    }
  };

  while (i < len) {
    const ch = source.charAt(i);
    const next = source.charAt(i + 1);

    if (ch === "/" && next === "/") {
      const start = i;
      i += 2;

      while (i < len && source[i] !== "\n") i += 1;
      pushSpaces(start, i);
      continue;
    }

    if (ch === "/" && next === "*") {
      const start = i;
      i += 2;

      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) i += 1;

      if (i < len) i += 2;
      pushSpaces(start, i);
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;

      while (i < len) {
        if (source[i] === "\\") {
          i += 2;
        } else if (source[i] === quote) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }

      pushSpaces(start, i);
      canStartRegex = false;
      lastWord = "";
      continue;
    }

    if (ch === "`") {
      const start = i;
      i += 1;

      while (i < len) {
        if (source[i] === "\\") {
          i += 2;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          pushSpaces(start, i + 2);
          i += 2;
          templateBraceDepths.push(braceDepth);
          braceDepth += 1;
          canStartRegex = true;
          lastWord = "";
          break;
        } else if (source[i] === "`") {
          i += 1;
          pushSpaces(start, i);
          canStartRegex = false;
          lastWord = "";
          break;
        } else {
          i += 1;
        }
      }

      if (i > start && out.length < i) {
        pushSpaces(start, i);
      }

      continue;
    }

    if (ch === "/" && canStartRegex) {
      const start = i;
      i += 1;
      let inClass = false;

      while (i < len) {
        const rc = source.charAt(i);

        if (rc === "\\") {
          i += 2;
        } else if (rc === "[") {
          inClass = true;
          i += 1;
        } else if (rc === "]" && inClass) {
          inClass = false;
          i += 1;
        } else if (rc === "/" && !inClass) {
          i += 1;

          while (i < len && /[a-z]/i.test(source[i] ?? "")) i += 1;
          break;
        } else if (rc === "\n") {
          break;
        } else {
          i += 1;
        }
      }

      pushSpaces(start, i);
      canStartRegex = false;
      lastWord = "";
      continue;
    }

    if (
      ch === "}" &&
      templateBraceDepths.length > 0 &&
      braceDepth - 1 === templateBraceDepths[templateBraceDepths.length - 1]
    ) {
      templateBraceDepths.pop();
      braceDepth -= 1;
      const start = i;
      out.push(" ");
      i += 1;

      while (i < len) {
        if (source[i] === "\\") {
          i += 2;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          pushSpaces(start + 1, i + 2);
          i += 2;
          templateBraceDepths.push(braceDepth);
          braceDepth += 1;
          canStartRegex = true;
          lastWord = "";
          break;
        } else if (source[i] === "`") {
          i += 1;
          pushSpaces(start + 1, i);
          canStartRegex = false;
          lastWord = "";
          break;
        } else {
          i += 1;
        }
      }

      if (out.length < i) {
        pushSpaces(start + 1, i);
      }

      continue;
    }

    out.push(ch);

    if (ch === "{") {
      braceDepth += 1;
      canStartRegex = true;
      lastWord = "";
    } else if (ch === "}") {
      if (braceDepth > 0) braceDepth -= 1;
      canStartRegex = true;
      lastWord = "";
    } else if (
      ch === "(" ||
      ch === "[" ||
      ch === "," ||
      ch === ";" ||
      ch === ":" ||
      ch === "=" ||
      ch === "!" ||
      ch === "&" ||
      ch === "|" ||
      ch === "^" ||
      ch === "~" ||
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "%" ||
      ch === "<" ||
      ch === ">" ||
      ch === "?"
    ) {
      canStartRegex = true;
      lastWord = "";
    } else if (ch === ")" || ch === "]") {
      canStartRegex = false;
      lastWord = "";
    } else if (isIdentChar(source.charCodeAt(i))) {
      lastWord += ch;
      canStartRegex = false;
    } else if (!/\s/.test(ch)) {
      lastWord = "";
      canStartRegex = false;
    } else if (lastWord.length > 0 && REGEX_PRECEDING_KEYWORDS.has(lastWord)) {
      canStartRegex = true;
      lastWord = "";
    }

    i += 1;
  }

  return out.join("");
}

const GLOBAL_TARGET = String.raw`(?:${GLOBAL_OBJECT}|\(\s*${GLOBAL_OBJECT}\s+as\b[^)]*\))`;

const GLOBAL_MEMBER = String.raw`(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])`;

const ISOLATION_REQUIRING_API = new RegExp(
  [
    String.raw`\bvi\.(mock|doMock|unmock|doUnmock|resetModules|stubGlobal|stubEnv|useFakeTimers|setSystemTime)\(`,
    String.raw`\bprocess\.chdir\(`,
    String.raw`\bprocess\.env(?:${GLOBAL_MEMBER})?\s*=[^=]`,
    String.raw`\bdelete\s+process\.env\b`,
    String.raw`\b${GLOBAL_TARGET}(?:${GLOBAL_MEMBER})+\s*=[^=]`,
    String.raw`\bdelete\s+${GLOBAL_TARGET}(?![\w$])`,
    String.raw`\b(?:Object\.(?:defineProperty|defineProperties|assign)|Reflect\.(?:set|defineProperty|deleteProperty))\(\s*${GLOBAL_TARGET}(?![\w$])`,
  ].join("|"),
);

const IMPORT_SPECIFIER =
  /\b(?:import|export)\b[^'"]*?\bfrom\s*["']([^"']+)["']|\bimport\s*\(?\s*["']([^"']+)["']|\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;

const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".mjs",
  ".cjs",
  ".js",
  ".jsx",
];

const TEST_SUPPORT_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "__mocks__",
  "__fixtures__",
  "fixtures",
  "testing",
  "test-utils",
]);

const TEST_SUPPORT_FILE =
  /(^|[.-])(test|tests|mock|mocks|harness|fixture|fixtures|helpers?)(\.|-|$)/;

function isTestSupportModule(relativePath: string): boolean {
  const segments = relativePath.split(path.sep);
  const baseName = (segments.pop() ?? "").replace(/\.[cm]?[jt]sx?$/, "");

  return (
    segments.some((segment) => TEST_SUPPORT_DIRS.has(segment)) ||
    TEST_SUPPORT_FILE.test(baseName)
  );
}

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

const SKIP_DIRS = new Set(["node_modules", "dist"]);

const ENVIRONMENT_DOCBLOCK = /@(?:vitest|jest)-environment\s+([\w-]+)/;

const ISOLATED_ENVIRONMENTS = new Set(["jsdom", "happy-dom"]);

export interface PartitionOptions {
  aliases?: Record<string, string>;
}

export interface SharedTestFileGroup {
  environment: string | null;
  files: string[];
}

export interface TestFilePartition {
  shared: SharedTestFileGroup[];
  isolated: string[];
}

interface IsolationScan {
  pkgDir: string;
  aliases: Record<string, string>;
  memo: Map<string, boolean>;
  visiting: Set<string>;
  dirEntries: Map<string, Set<string> | null>;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isFileCached(filePath: string, scan: IsolationScan): boolean {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  let entries = scan.dirEntries.get(dir);

  if (entries === undefined) {
    try {
      const dirents = readdirSync(dir, { withFileTypes: true });
      const fileNames = new Set<string>();

      for (const dirent of dirents) {
        if (dirent.isFile()) {
          fileNames.add(dirent.name);
        } else if (dirent.isSymbolicLink()) {
          if (isFile(path.join(dir, dirent.name))) {
            fileNames.add(dirent.name);
          }
        }
      }

      entries = fileNames;
    } catch {
      entries = null;
    }

    scan.dirEntries.set(dir, entries);
  }

  return entries !== null && entries.has(name);
}

function resolveLocalImport(
  fromFile: string,
  specifier: string,
  scan: IsolationScan,
): string | null {
  let base: string | null = null;

  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    for (const [alias, target] of Object.entries(scan.aliases)) {
      if (specifier === alias || specifier.startsWith(`${alias}/`)) {
        base = path.resolve(
          scan.pkgDir,
          target,
          specifier.slice(alias.length + 1),
        );
        break;
      }
    }
  }

  if (base === null) return null;
  const withoutJs = base.replace(/\.[cm]?jsx?$/, "");

  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((extension) => withoutJs + extension),
    ...SOURCE_EXTENSIONS.map((extension) =>
      path.join(base, `index${extension}`),
    ),
  ];

  for (const candidate of candidates) {
    const relative = path.relative(scan.pkgDir, candidate);

    if (
      relative.startsWith("..") ||
      relative.split(path.sep).includes("node_modules")
    ) {
      continue;
    }

    if (!isFileCached(candidate, scan)) continue;

    return isTestSupportModule(relative) ? candidate : null;
  }

  return null;
}

function requiresIsolation(
  file: string,
  scan: IsolationScan,
  preloadedSource?: string,
): boolean {
  const memo = scan.memo.get(file);

  if (memo !== undefined) return memo;

  if (scan.visiting.has(file)) return false;
  scan.visiting.add(file);
  const source = preloadedSource ?? readFileSync(file, "utf8");
  let result = ISOLATION_REQUIRING_API.test(stripCommentsAndLiterals(source));

  if (!result) {
    for (const match of source.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3];

      if (specifier === undefined) continue;
      const target = resolveLocalImport(file, specifier, scan);

      if (target !== null && requiresIsolation(target, scan)) {
        result = true;
        break;
      }
    }
  }

  scan.visiting.delete(file);
  scan.memo.set(file, result);

  return result;
}

export function partitionTestFiles(
  pkgDir: string,
  roots: string[],
  options: PartitionOptions = {},
): TestFilePartition {
  const scan: IsolationScan = {
    pkgDir,
    aliases: options.aliases ?? {},
    memo: new Map(),
    visiting: new Set(),
    dirEntries: new Map(),
  };

  const sharedByEnvironment = new Map<string | null, Set<string>>();
  const isolated = new Set<string>();

  const classify = (fullPath: string) => {
    const relative = path.relative(pkgDir, fullPath).split(path.sep).join("/");

    const source = readFileSync(fullPath, "utf8");
    const environment = ENVIRONMENT_DOCBLOCK.exec(source)?.[1] ?? null;

    if (
      ISOLATED_ENVIRONMENTS.has(environment ?? "node") ||
      requiresIsolation(fullPath, scan, source)
    ) {
      isolated.add(relative);
    } else {
      let group = sharedByEnvironment.get(environment);

      if (!group) {
        group = new Set();
        sharedByEnvironment.set(environment, group);
      }

      group.add(relative);
    }
  };

  const walk = (dir: string) => {
    let entries;

    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(fullPath);
      } else if (TEST_FILE.test(entry.name)) {
        classify(fullPath);
      }
    }
  };

  for (const root of new Set(roots)) {
    const fullPath = path.join(pkgDir, root);

    if (TEST_FILE.test(root) && isFile(fullPath)) classify(fullPath);
    else walk(fullPath);
  }

  const shared = [...sharedByEnvironment]
    .map(([environment, files]) => ({ environment, files: [...files].sort() }))
    .sort((a, b) => {
      if (a.environment === null) return -1;

      if (b.environment === null) return 1;

      return a.environment.localeCompare(b.environment);
    });

  return { shared, isolated: [...isolated].sort() };
}

export interface SharedWorkerProjectConfig extends ViteUserConfig {
  extends: true;
  test: NonNullable<ViteUserConfig["test"]> & {
    name: string;
    include: string[];
    exclude: string[];
  };
}

export interface SharedWorkerProjectsArgs {
  pkgDir: string;
  name: string;
  include: string[];
  exclude?: string[];
  aliases?: Record<string, string>;
  partition?: TestFilePartition;
  sharedPool?: "threads" | "forks";
}

function matchesGlobList(
  relativeFile: string,
  patterns: readonly string[],
): boolean {
  return patterns.some((rawPattern) => {
    const pattern = rawPattern.replace(/^\.\//u, "");

    return (
      relativeFile === pattern || path.posix.matchesGlob(relativeFile, pattern)
    );
  });
}

export function sharedWorkerProjects(
  args: SharedWorkerProjectsArgs,
): SharedWorkerProjectConfig[] {
  const exclude = args.exclude ?? ["dist/**", "node_modules/**"];
  const options: PartitionOptions = {};

  if (args.aliases !== undefined) options.aliases = args.aliases;

  const rawPartition =
    args.partition ??
    partitionTestFiles(args.pkgDir, args.include.map(globRoot), options);

  const keepFile = (file: string) =>
    matchesGlobList(file, args.include) && !matchesGlobList(file, exclude);

  const partition: TestFilePartition = {
    shared: rawPartition.shared
      .map((group) => ({
        environment: group.environment,
        files: group.files.filter(keepFile),
      }))
      .filter((group) => group.files.length > 0),
    isolated: rawPartition.isolated.filter(keepFile),
  };

  const allFiles = [
    ...partition.shared.flatMap((group) => group.files),
    ...partition.isolated,
  ];

  if (allFiles.length === 0) {
    return [
      {
        extends: true,
        test: {
          name: args.name,
          include: args.include,
          exclude,
          pool: args.sharedPool ?? "forks",
        },
      },
    ];
  }

  const projects: SharedWorkerProjectConfig[] = partition.shared.map(
    (group) => ({
      extends: true,
      test: {
        name:
          group.environment === null
            ? args.name
            : `${args.name}:${group.environment}`,
        include: group.files,
        exclude,
        isolate: false,
        pool: args.sharedPool ?? "forks",
      },
    }),
  );

  if (partition.isolated.length > 0) {
    projects.push({
      extends: true,
      test: {
        name: `${args.name}:isolated`,
        include: partition.isolated,
        exclude,
        pool: "forks",
        env: { OMNYO_VITEST_ISOLATED: "1" },
      },
    });
  }

  return projects;
}

export class SharedWorkerSequencer extends BaseSequencer {
  override async sort(
    files: TestSpecification[],
  ): Promise<TestSpecification[]> {
    const sorted = this.ctx.config.sequence.shuffle
      ? shuffle(
          [...files].sort(
            (a, b) =>
              a.project.name.localeCompare(b.project.name) ||
              a.moduleId.localeCompare(b.moduleId) ||
              a.pool.localeCompare(b.pool),
          ),
          this.ctx.config.sequence.seed,
        )
      : await super.sort(files);

    const rank = (spec: TestSpecification) =>
      spec.project.config.isolate ? 0 : 1;

    return sorted
      .map((spec, index) => ({ spec, index }))
      .sort(
        (a, b) =>
          rank(a.spec) - rank(b.spec) ||
          a.spec.project.name.localeCompare(b.spec.project.name) ||
          a.index - b.index,
      )
      .map(({ spec }) => spec);
  }
}

function globRoot(glob: string): string {
  const segments = glob.split("/");
  const literal: string[] = [];

  for (const segment of segments) {
    if (/[*?{}[\]]/.test(segment)) break;
    literal.push(segment);
  }

  return literal.length > 0 ? literal.join("/") : ".";
}

function forkablePluginPathsCacheInputs(): Plugin {
  return {
    name: "omnyo:forkable-plugin-paths-cache-inputs",
    configureVitest({ project, experimental_defineCacheKeyGenerator }) {
      if (
        !project.vite.config.plugins.some(
          ({ name }) => name === "omnyo:forkable-plugin-paths",
        )
      )
        return;

      const repoRoot = path.dirname(fileURLToPath(import.meta.url));

      const list = readFileSync(
        path.join(repoRoot, "scripts", "forkable-plugins.json"),
        "utf8",
      );

      const hash = createHash("sha1").update(list);

      for (const pluginDir of (JSON.parse(list) as { plugins: string[] })
        .plugins) {
        hash.update(
          readFileSync(path.join(repoRoot, pluginDir, "tsconfig.json"), "utf8"),
        );
      }

      const key = hash.digest("hex");
      experimental_defineCacheKeyGenerator(() => key);
    },
  };
}

/**
 * Vitest's fs module cache skips modules that call `import.meta.glob(`, because
 * their output depends on which files exist. Its check misses calls with a type
 * argument, `import.meta.glob<T>(`, so those modules kept a stale file list
 * from the cache and new pages went unseen. Skip caching them too.
 */
const TYPED_GLOB = /import\.meta\.glob\s*</u;

function typedGlobModulesSkipFsCache(): Plugin {
  return {
    name: "omnyo:typed-glob-modules-skip-fs-cache",
    configureVitest({ experimental_defineCacheKeyGenerator }) {
      experimental_defineCacheKeyGenerator(({ sourceCode }) =>
        TYPED_GLOB.test(sourceCode) ? false : undefined,
      );
    },
  };
}

export function defineWorkspaceTestConfig(
  config: ViteUserConfig,
): ViteUserConfig {
  return mergeConfig(
    {
      plugins: [
        forkablePluginPathsCacheInputs(),
        typedGlobModulesSkipFsCache(),
      ],
      resolve: {
        conditions: ["source"],
      },
      test: {
        experimental: { fsModuleCache: true },
        unstubGlobals: true,
        unstubEnvs: true,
        env: {
          GIT_CONFIG_COUNT: "2",
          GIT_CONFIG_KEY_0: "commit.gpgsign",
          GIT_CONFIG_VALUE_0: "false",
          GIT_CONFIG_KEY_1: "tag.gpgsign",
          GIT_CONFIG_VALUE_1: "false",
          OMNYO_VAULT_KEY_STORE: "key-file",
        },
        globalSetup: [
          fileURLToPath(new URL("./vitest.global-tmpdir.ts", import.meta.url)),
        ],
        sequence: { sequencer: SharedWorkerSequencer },
        coverage: {
          provider: "v8",
          include: ["**/*.{ts,tsx,js,jsx,mjs,cjs}"],
          exclude: [
            "**/*.d.ts",
            "**/*.test.{ts,tsx,js,jsx,mjs,cjs}",
            "**/*.spec.{ts,tsx,js,jsx,mjs,cjs}",
            "**/*.stories.{ts,tsx,js,jsx}",
            "**/*.gen.{ts,tsx,js,jsx}",
            "**/__fixtures__/**",
            "**/__tests__/**",
            "**/generated/**",
            ".turbo/**",
            "coverage/**",
            "dist/**",
            "node_modules/**",
            "scripts/**",
            "test/**",
            "tests/**",
            "*.config.{ts,js,mts,mjs}",
            "vite.{ts,js,mts,mjs}",
            "vitest.{ts,js,mts,mjs}",
          ],
          reporter: ["text-summary", "json-summary"],
        },
      },
      ssr: {
        resolve: {
          conditions: ["source"],
          externalConditions: ["source"],
        },
      },
    },
    config,
  );
}
