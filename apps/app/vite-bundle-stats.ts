import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import type { Plugin } from "vite";

interface BundleBootChunk {
  fileName: string;
  bytes: number;
  packages: string[];
}

export interface BundleChunk extends BundleBootChunk {
  appModules: string[];
  imports: string[];
  facade: string | null;
}

interface BundleRouteClosure {
  entries: string[];
  chunks: BundleBootChunk[];
}

export interface BundleStats {
  entry: string;
  bootChunks: BundleBootChunk[];
  chunks: BundleChunk[];
  routeClosures: Record<string, BundleRouteClosure>;
}

const MEASURED_ROUTE_CLOSURES: Record<string, readonly string[]> = {
  AppShell: ["/src/app-entry.tsx"],
  PluginFrontend: ["/src/lib/plugin-frontend.ts"],
  ThreadPage: [
    "/src/views/SplitWorkspaceRoute.tsx",
    "/src/views/thread-detail/ThreadDetailView.tsx",
  ],
  NewThreadPage: [
    "/src/views/SplitWorkspaceRoute.tsx",
    "/src/views/RootComposeView.tsx",
  ],
};

export interface BundleStatsChunkInput {
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  imports: readonly string[];
  moduleIds: readonly string[];
  code: string;
}

export function computeBundleStats(
  chunks: readonly BundleStatsChunkInput[],
  measuredRouteClosures: Record<string, readonly string[]>,
  warn: (message: string) => void,
  appDir: string,
  entryFileNames?: readonly string[],
): BundleStats | null {
  const byFileName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));

  const entries =
    entryFileNames === undefined
      ? chunks.filter((chunk) => chunk.isEntry)
      : chunks.filter((chunk) => entryFileNames.includes(chunk.fileName));

  const entry = entries[0];

  if (entry === undefined) return null;

  const staticClosure = (
    startFileName: string,
    skip: ReadonlySet<string>,
  ): Set<string> => {
    const closure = new Set<string>();

    const walk = (fileName: string): void => {
      if (closure.has(fileName) || skip.has(fileName)) return;
      closure.add(fileName);
      const chunk = byFileName.get(fileName);

      if (chunk === undefined) return;

      for (const imported of chunk.imports) walk(imported);
    };

    walk(startFileName);

    return closure;
  };

  const describeChunk = (chunk: BundleStatsChunkInput): BundleBootChunk => {
    const packages = new Set<string>();

    for (const moduleId of chunk.moduleIds) {
      const name = packageNameOf(moduleId);

      if (name !== null) packages.add(name);
    }

    return {
      fileName: chunk.fileName,
      bytes: Buffer.byteLength(chunk.code),
      packages: [...packages].sort(),
    };
  };

  const describeChunks = (
    fileNames: ReadonlySet<string>,
  ): BundleBootChunk[] => {
    const described: BundleBootChunk[] = [];

    for (const fileName of [...fileNames].sort()) {
      const chunk = byFileName.get(fileName);

      if (chunk === undefined) continue;
      described.push(describeChunk(chunk));
    }

    return described;
  };

  const bootFileNames = new Set(
    entries.flatMap((chunk) => [...staticClosure(chunk.fileName, new Set())]),
  );

  const bootChunks = describeChunks(bootFileNames);

  const allChunks: BundleChunk[] = [];

  for (const chunk of [...chunks].sort((a, b) =>
    a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0,
  )) {
    allChunks.push({
      ...describeChunk(chunk),
      imports: [...chunk.imports].sort(),
      appModules: chunk.moduleIds
        .map((id) => relative(appDir, id).split(sep).join("/"))
        .filter((id) => id.startsWith("src/"))
        .sort(),
      facade:
        chunk.facadeModuleId === null
          ? null
          : relative(appDir, chunk.facadeModuleId).split(sep).join("/"),
    });
  }

  const routeClosures: Record<string, BundleRouteClosure> = {};

  for (const [name, sourceSuffixes] of Object.entries(measuredRouteClosures)) {
    const entries: string[] = [];

    for (const sourceSuffix of sourceSuffixes) {
      const routeChunk = chunks.find(
        (chunk) =>
          chunk.facadeModuleId?.endsWith(sourceSuffix) ||
          chunk.moduleIds.some((id) => id.endsWith(sourceSuffix)),
      );

      if (routeChunk === undefined) {
        warn(
          `no chunk contains ${sourceSuffix}; the ${name} route closure is not recorded`,
        );
        break;
      }

      if (bootFileNames.has(routeChunk.fileName)) {
        warn(
          `${sourceSuffix} is in the boot payload (${routeChunk.fileName}); the ${name} route closure is not recorded`,
        );
        break;
      }

      entries.push(routeChunk.fileName);
    }

    if (entries.length !== sourceSuffixes.length) continue;
    const closure = new Set<string>();

    for (const fileName of entries) {
      for (const member of staticClosure(fileName, bootFileNames)) {
        closure.add(member);
      }
    }

    routeClosures[name] = { entries, chunks: describeChunks(closure) };
  }

  return {
    entry: entry.fileName,
    bootChunks,
    chunks: allChunks,
    routeClosures,
  };
}

export function bundleStats(): Plugin {
  let appDir = "";
  let pendingStats: BundleStats | null = null;

  const collectFromBundle = (
    bundle: Record<
      string,
      | {
          type: "chunk";
          fileName: string;
          isEntry: boolean;
          facadeModuleId: string | null;
          imports: readonly string[];
          moduleIds?: readonly string[];
          code: string;
        }
      | {
          type: "asset";
          fileName: string;
          source: string | Uint8Array;
        }
    >,
    warn: (message: string) => void,
  ): BundleStats | null => {
    const chunks: BundleStatsChunkInput[] = [];

    for (const output of Object.values(bundle)) {
      if (output.type !== "chunk") continue;
      chunks.push({
        fileName: output.fileName,
        isEntry: output.isEntry,
        facadeModuleId: output.facadeModuleId,
        imports: output.imports,
        moduleIds: output.moduleIds ?? [],
        code: output.code,
      });
    }

    const html = bundle["index.html"];

    const entryFileNames =
      html?.type === "asset" && typeof html.source === "string"
        ? [...html.source.matchAll(/<script\b([^>]*)>/giu)]
            .filter(([, attrs]) => /\btype=["']module["']/iu.test(attrs ?? ""))
            .flatMap(([, attrs]) => {
              const src = attrs?.match(/\bsrc=["']([^"']+)["']/iu)?.[1];

              if (src === undefined) return [];

              const pathname = new URL(src, "https://omnyo.invalid/").pathname;

              return chunks
                .filter((chunk) => pathname.endsWith(`/${chunk.fileName}`))
                .map((chunk) => chunk.fileName);
            })
        : undefined;

    return computeBundleStats(
      chunks,
      MEASURED_ROUTE_CLOSURES,
      warn,
      appDir,
      entryFileNames,
    );
  };

  return {
    name: "omnyo:bundle-stats",
    apply: "build",
    configResolved(config) {
      appDir = config.root;
    },
    buildStart() {
      pendingStats = null;
    },
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        pendingStats = collectFromBundle(bundle, (message) =>
          this.warn(message),
        );
      },
    },
    async writeBundle(_options, bundle) {
      const stats =
        pendingStats ??
        collectFromBundle(bundle, (message) => this.warn(message));

      pendingStats = null;

      if (stats === null) return;
      const target = resolve(appDir, "bundle-stats.json");
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(stats, null, 2)}\n`);
    },
  };
}

function packageNameOf(moduleId: string): string | null {
  const marker = moduleId.lastIndexOf("node_modules/");

  if (marker < 0) return null;
  const segments = moduleId.slice(marker + "node_modules/".length).split("/");
  const [first, second] = segments;

  if (first === undefined) return null;

  if (first.startsWith("@"))
    return second === undefined ? null : `${first}/${second}`;

  return first;
}
