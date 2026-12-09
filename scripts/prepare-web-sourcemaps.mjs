import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import {
  appendFile,
  mkdir,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mapLimit } from "./lib/build-cache.mjs";

const DEFAULT_DIST_DIR = "apps/app/dist";

const DEFAULT_SOURCEMAPS_DIR = "apps/app/.sourcemaps";

export function deriveDebugId(content) {
  const digest = createHash("sha256").update(content).digest();
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function buildSentryDebugIdSnippet(jsContent, debugId) {
  return [
    jsContent.endsWith("\n") ? "" : "\n",
    `;!function(){try{var e="undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof globalThis?globalThis:"undefined"!=typeof self?self:{},n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="${debugId}",e._sentryDebugIdIdentifier="sentry-dbid-${debugId}")}catch(e){}}();\n`,
    `//# debugId=${debugId}\n`,
  ].join("");
}

export function injectDebugIdIntoMapJson(mapRaw, debugId) {
  const trimmed = mapRaw.trim();

  if (
    trimmed.length > 2 &&
    !trimmed.includes('"debugId"') &&
    trimmed[0] === "{" &&
    trimmed[trimmed.length - 1] === "}" &&
    /^\{\s*"/u.test(trimmed)
  ) {
    return `{"debugId":${JSON.stringify(debugId)},${trimmed.slice(1)}\n`;
  }

  const mapJson = JSON.parse(mapRaw);
  mapJson.debugId = debugId;

  return `${JSON.stringify(mapJson)}\n`;
}

async function walkFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });

  const nestedFiles = await Promise.all(
    entries.map((entry) => {
      const filePath = join(dir, entry.name);

      return entry.isDirectory() ? walkFiles(filePath) : [filePath];
    }),
  );

  return nestedFiles.flat();
}

export async function prepareWebSourcemaps(args) {
  const distDir = resolve(args.distDir ?? DEFAULT_DIST_DIR);
  const sourcemapsDir = resolve(args.sourcemapsDir ?? DEFAULT_SOURCEMAPS_DIR);

  if (!existsSync(distDir)) {
    throw new Error(`Missing build directory ${distDir}`);
  }

  await rm(sourcemapsDir, { recursive: true, force: true });
  await mkdir(sourcemapsDir, { recursive: true });

  const mapFiles = (await walkFiles(distDir))
    .filter((filePath) => filePath.endsWith(".map"))
    .sort();

  const targetDirs = new Set(
    mapFiles.map((mapPath) =>
      dirname(join(sourcemapsDir, relative(distDir, mapPath))),
    ),
  );

  await mapLimit([...targetDirs], 32, (dir) => mkdir(dir, { recursive: true }));

  const results = await mapLimit(mapFiles, 32, async (mapPath) => {
    const relPath = relative(distDir, mapPath);
    const targetMapPath = join(sourcemapsDir, relPath);
    const assetPath = mapPath.slice(0, -4);
    const isScript = assetPath.endsWith(".js") || assetPath.endsWith(".mjs");

    if (isScript && existsSync(assetPath)) {
      const jsContent = await readFile(assetPath, "utf8");
      const debugId = deriveDebugId(jsContent);
      const snippet = buildSentryDebugIdSnippet(jsContent, debugId);
      const mapRaw = await readFile(mapPath, "utf8");

      await Promise.all([
        appendFile(assetPath, snippet, "utf8"),
        writeFile(
          targetMapPath,
          injectDebugIdIntoMapJson(mapRaw, debugId),
          "utf8",
        ),
      ]);

      await unlink(mapPath);

      return 1;
    }

    const rawMap = await readFile(mapPath);
    await writeFile(targetMapPath, rawMap);
    await unlink(mapPath);

    return 0;
  });

  const injectedCount = results.reduce((sum, count) => sum + count, 0);

  return {
    injectedCount,
    totalMapCount: mapFiles.length,
    sourcemapsDir,
  };
}

async function main() {
  const [distArg, sourcemapsArg] = process.argv.slice(2);

  const result = await prepareWebSourcemaps({
    distDir: distArg ?? DEFAULT_DIST_DIR,
    sourcemapsDir: sourcemapsArg ?? DEFAULT_SOURCEMAPS_DIR,
  });

  console.log(
    `prepared ${result.injectedCount} JS sourcemaps (${result.totalMapCount} total .map files moved to ${result.sourcemapsDir})`,
  );
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  await main();
}
