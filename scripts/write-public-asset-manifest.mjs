import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const ENTRY_SCRIPT_RE =
  /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\/assets\/([^"']+\.js)["'][^>]*>/u;

function parseArgs(argv) {
  let distDir = null;
  let outDir = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--dist") {
      distDir = argv[i + 1] ?? null;
      i += 1;
      continue;
    }

    if (arg === "--out") {
      outDir = argv[i + 1] ?? null;
      i += 1;
      continue;
    }

    if (distDir === null) {
      distDir = arg;
      continue;
    }

    if (outDir === null) {
      outDir = arg;
    }
  }

  return {
    distDir: resolve(distDir ?? "dist"),
    outDir: resolve(outDir ?? distDir ?? "dist"),
  };
}

function isShippableAsset(name) {
  return (
    !name.endsWith(".br") &&
    !name.endsWith(".gz") &&
    !name.endsWith(".map") &&
    !name.startsWith(".")
  );
}

async function main() {
  const { distDir, outDir } = parseArgs(process.argv.slice(2));
  const indexHtml = await readFile(join(distDir, "index.html"), "utf8");
  const entryMatch = ENTRY_SCRIPT_RE.exec(indexHtml);

  if (entryMatch === null || entryMatch[1] === undefined) {
    throw new Error(`Could not find /assets/*.js module script in ${distDir}/index.html`);
  }

  const entryAsset = entryMatch[1];
  const entries = await readdir(join(distDir, "assets"), { withFileTypes: true });

  const files = entries
    .filter((entry) => entry.isFile() && isShippableAsset(entry.name))
    .map((entry) => entry.name)
    .sort();

  if (!files.includes(entryAsset)) {
    throw new Error(`Entry asset ${entryAsset} missing from ${distDir}/assets`);
  }

  await mkdir(outDir, { recursive: true });
  await writeFile(
    join(outDir, "manifest.json"),
    `${JSON.stringify({ entryAsset, files }, null, 2)}\n`,
    "utf8",
  );
}

await main();
