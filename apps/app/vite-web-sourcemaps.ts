import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import {
  atomicWriteFile,
  mapLimit,
  resolveGitCommonCacheDir,
  sha256Hex,
} from "../../scripts/lib/build-cache.mjs";
import {
  buildSentryDebugIdSnippet,
  deriveDebugId,
  injectDebugIdIntoMapJson,
} from "../../scripts/prepare-web-sourcemaps.mjs";

export interface FinalizedBundleFile {
  relativePath: string;
  content: Buffer;
}

interface SourcemapManifestEntry {
  size: number;
  sha256: string;
}

function toUtf8String(source: string | Uint8Array): string {
  return typeof source === "string"
    ? source
    : Buffer.from(source).toString("utf8");
}

function toBuffer(source: string | Uint8Array): Buffer {
  return typeof source === "string"
    ? Buffer.from(source, "utf8")
    : Buffer.from(source.buffer, source.byteOffset, source.byteLength);
}

async function listExistingMapFiles(rootDir: string): Promise<string[]> {
  let entries;

  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const nested = await Promise.all(
    entries.map((entry) => {
      const fullPath = join(rootDir, entry.name);

      return entry.isDirectory() ? listExistingMapFiles(fullPath) : [fullPath];
    }),
  );

  return nested.flat();
}

export function webSourcemaps(options?: {
  sourcemapsDir?: string;
  onAssetsFinalized?: (files: FinalizedBundleFile[]) => void;
}): Plugin {
  const selfDir = dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolve(selfDir, "../..");
  let appRoot = selfDir;

  return {
    name: "omnyo:web-sourcemaps",
    apply: "build",
    configResolved(config) {
      appRoot = config.root;
    },
    generateBundle: {
      order: "post",
      async handler(_outputOptions, bundle) {
        const targetDirRaw =
          options?.sourcemapsDir ??
          process.env.OMNYO_VITE_SOURCEMAPS_DIR?.trim();

        const mapFileNames = Object.keys(bundle)
          .filter((fileName) => fileName.endsWith(".map"))
          .sort();

        if (targetDirRaw && mapFileNames.length > 0) {
          const sourcemapsDir = resolve(appRoot, targetDirRaw);
          const manifestKey = sha256Hex(sourcemapsDir);

          const manifestCacheDir = resolveGitCommonCacheDir(
            repoRoot,
            "sourcemaps-manifest-v1",
            join(appRoot, "node_modules/.vite/sourcemaps-manifest"),
          );

          const manifestPath = join(manifestCacheDir, `${manifestKey}.json`);

          let previousManifest: Record<string, SourcemapManifestEntry> = {};

          try {
            const parsed: unknown = JSON.parse(
              await readFile(manifestPath, "utf8"),
            );

            if (
              typeof parsed === "object" &&
              parsed !== null &&
              !Array.isArray(parsed)
            ) {
              previousManifest = parsed as Record<
                string,
                SourcemapManifestEntry
              >;
            }
          } catch {}

          const preparedMaps: Array<{
            relPath: string;
            content: Buffer;
            sha256: string;
          }> = [];

          let injectedCount = 0;

          for (const mapFileName of mapFileNames) {
            const mapItem = bundle[mapFileName];

            if (!mapItem || mapItem.type !== "asset") continue;

            const assetFileName = mapFileName.slice(0, -4);

            const isScript =
              assetFileName.endsWith(".js") || assetFileName.endsWith(".mjs");

            const assetItem = bundle[assetFileName];

            let mapOutput: string | Uint8Array;

            if (isScript && assetItem) {
              const jsContent =
                assetItem.type === "chunk"
                  ? assetItem.code
                  : toUtf8String(assetItem.source);

              const debugId = deriveDebugId(jsContent);
              const updatedJs = `${jsContent}${buildSentryDebugIdSnippet(jsContent, debugId)}`;

              if (assetItem.type === "chunk") {
                assetItem.code = updatedJs;
              } else {
                assetItem.source = updatedJs;
              }

              mapOutput = injectDebugIdIntoMapJson(
                toUtf8String(mapItem.source),
                debugId,
              );
              injectedCount += 1;
            } else {
              mapOutput = mapItem.source;
            }

            const buffer = toBuffer(mapOutput);
            preparedMaps.push({
              relPath: mapFileName,
              content: buffer,
              sha256: sha256Hex(buffer),
            });

            delete bundle[mapFileName];
          }

          await mkdir(sourcemapsDir, { recursive: true });

          const expectedSet = new Set(
            preparedMaps.map((entry) => join(sourcemapsDir, entry.relPath)),
          );

          const existingFiles = await listExistingMapFiles(sourcemapsDir);

          await mapLimit(
            existingFiles.filter((filePath) => !expectedSet.has(filePath)),
            32,
            (stalePath) => rm(stalePath, { force: true }),
          );

          const uniqueDirs = new Set(
            preparedMaps.map((entry) =>
              dirname(join(sourcemapsDir, entry.relPath)),
            ),
          );

          await mapLimit([...uniqueDirs], 32, (dir) =>
            mkdir(dir, { recursive: true }),
          );

          const nextManifest: Record<string, SourcemapManifestEntry> = {};

          await mapLimit(preparedMaps, 32, async (entry) => {
            const targetPath = join(sourcemapsDir, entry.relPath);
            nextManifest[entry.relPath] = {
              size: entry.content.length,
              sha256: entry.sha256,
            };

            const prev = previousManifest[entry.relPath];

            if (
              prev !== undefined &&
              prev.sha256 === entry.sha256 &&
              prev.size === entry.content.length
            ) {
              const diskStat = await stat(targetPath).catch(() => null);

              if (diskStat !== null && diskStat.size === entry.content.length) {
                return;
              }
            }

            await atomicWriteFile(targetPath, entry.content);
          });

          await atomicWriteFile(manifestPath, JSON.stringify(nextManifest));

          console.info(
            `prepared ${injectedCount} JS sourcemaps (${preparedMaps.length} total .map files moved to ${sourcemapsDir})`,
          );
        }

        if (options?.onAssetsFinalized) {
          const finalized: FinalizedBundleFile[] = [];

          for (const item of Object.values(bundle)) {
            if (item.fileName.endsWith(".map")) continue;

            finalized.push({
              relativePath: item.fileName,
              content:
                item.type === "chunk"
                  ? Buffer.from(item.code, "utf8")
                  : toBuffer(item.source),
            });
          }

          options.onAssetsFinalized(finalized);
        }
      },
    },
  };
}
