import fs from "node:fs/promises";
import path from "node:path";
import { isFsErrorWithCode } from "./fs-errors.js";
import type { CacheReport } from "./insights.js";
import { measureWorktreeStorage } from "./worktrees/storage.js";

export async function inspectCaches(
  home: string,
  platform: NodeJS.Platform,
  signal: AbortSignal,
): Promise<CacheReport> {
  const npm = platform === "win32" ? "AppData/Local/npm-cache" : ".npm";

  const targets = [
    ["npm downloads", npm + "/_cacache"],
    ["npm executions", npm + "/_npx"],
    ["Gradle build cache", ".gradle/caches/build-cache-1"],
    [
      "pnpm cache",
      platform === "darwin"
        ? "Library/Caches/pnpm"
        : platform === "win32"
          ? "AppData/Local/pnpm-cache"
          : ".cache/pnpm",
    ],
  ];

  if (platform === "darwin")
    targets.push(
      ["React Native", "Library/Caches/ReactNative"],
      [
        "Xcode module cache",
        "Library/Developer/Xcode/DerivedData/ModuleCache.noindex",
      ],
      [
        "Xcode compilation cache",
        "Library/Developer/Xcode/DerivedData/CompilationCache.noindex",
      ],
    );
  const root = await fs.realpath(home);
  const dev = (await fs.stat(root)).dev;

  const rows = await Promise.all(
    targets.map(async ([name, relative]) => {
      const folder = path.join(root, relative);
      signal.throwIfAborted();

      try {
        const info = await fs.lstat(folder);

        if (
          !info.isDirectory() ||
          info.dev !== dev ||
          (await fs.realpath(folder)) !== folder
        )
          return {
            name,
            allocatedBytes: null,
            error: "Linked or non-local folder skipped",
          };
      } catch (error) {
        if (isFsErrorWithCode(error, "ENOENT")) return null;

        return {
          name,
          allocatedBytes: null,
          error: "Folder could not be inspected",
        };
      }

      const measurement = await measureWorktreeStorage(folder, []);
      signal.throwIfAborted();

      return {
        name,
        allocatedBytes:
          measurement.status === "measured" ? measurement.allocatedBytes : null,
        error: measurement.error,
      };
    }),
  );

  return rows
    .filter((row) => row !== null)
    .sort((a, b) => (b.allocatedBytes ?? 0) - (a.allocatedBytes ?? 0));
}
