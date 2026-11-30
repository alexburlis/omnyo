import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_DIST_DIR = "apps/app/dist";

const DEFAULT_SOURCEMAPS_DIR = "apps/app/.sourcemaps";

function deriveDebugId(content) {
  const digest = createHash("sha256").update(content).digest();
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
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

  let injectedCount = 0;

  for (const mapPath of mapFiles) {
    const relPath = relative(distDir, mapPath);
    const targetMapPath = join(sourcemapsDir, relPath);
    await mkdir(dirname(targetMapPath), { recursive: true });

    const assetPath = mapPath.slice(0, -4);
    const isScript = assetPath.endsWith(".js") || assetPath.endsWith(".mjs");

    if (isScript && existsSync(assetPath)) {
      const jsContent = await readFile(assetPath, "utf8");
      const debugId = deriveDebugId(jsContent);

      const snippet = [
        jsContent.endsWith("\n") ? "" : "\n",
        `;!function(){try{var e="undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof globalThis?globalThis:"undefined"!=typeof self?self:{},n=(new e.Error).stack;n&&(e._sentryDebugIds=e._sentryDebugIds||{},e._sentryDebugIds[n]="${debugId}",e._sentryDebugIdIdentifier="sentry-dbid-${debugId}")}catch(e){}}();\n`,
        `//# debugId=${debugId}\n`,
      ].join("");

      await writeFile(assetPath, `${jsContent}${snippet}`, "utf8");

      const mapRaw = await readFile(mapPath, "utf8");
      const mapJson = JSON.parse(mapRaw);
      mapJson.debugId = debugId;
      await writeFile(targetMapPath, `${JSON.stringify(mapJson)}\n`, "utf8");
      injectedCount += 1;
    } else {
      const rawMap = await readFile(mapPath);
      await writeFile(targetMapPath, rawMap);
    }

    await unlink(mapPath);
  }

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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
