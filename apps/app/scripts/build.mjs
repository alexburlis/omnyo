import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { precompressDirectory } from "../../../scripts/precompress-app-dist.mjs";
import { generatePwaIcons } from "./generate-pwa-icons.mjs";

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));

const assetsOnly = process.argv.includes("--assets-only");

const distDir = resolve(appDir, "dist");

const sourcemapsDir = resolve(appDir, ".sourcemaps");

await generatePwaIcons({ checkOnly: false });

if (assetsOnly) {
  delete process.env.OMNYO_VITE_SOURCEMAPS_DIR;
} else {
  process.env.OMNYO_VITE_SOURCEMAPS_DIR = sourcemapsDir;
}

let inMemoryFiles;

const collectFinalizedAssetsPlugin = {
  name: "omnyo:collect-finalized-assets",
  apply: "build",
  writeBundle(_outputOptions, bundle) {
    if (!("index.html" in bundle)) {
      return;
    }

    const files = [];

    for (const item of Object.values(bundle)) {
      if (item.fileName.endsWith(".map")) {
        continue;
      }

      const content =
        item.type === "chunk"
          ? Buffer.from(item.code, "utf8")
          : typeof item.source === "string"
            ? Buffer.from(item.source, "utf8")
            : Buffer.from(
                item.source.buffer,
                item.source.byteOffset,
                item.source.byteLength,
              );

      files.push({
        relativePath: item.fileName,
        content,
      });
    }

    inMemoryFiles = files;
  },
};

await build({
  root: appDir,
  configFile: resolve(appDir, "vite.config.ts"),
  logLevel: "warn",
  plugins: [collectFinalizedAssetsPlugin],
});

const compressed = await precompressDirectory({
  distDir,
  inMemoryFiles,
});

console.log(
  `precompressed ${compressed.sourceFiles} files (${compressed.brotliFiles} br, ${compressed.gzipFiles} gzip) in ${distDir}`,
);
