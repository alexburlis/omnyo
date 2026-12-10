import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

async function atomicWriteFile(targetPath, data) {
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await writeFile(tempPath, data);
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function resolveCacheDir(startDir) {
  try {
    const { resolveGitCommonCacheDir } =
      await import("../../../scripts/lib/build-cache.mjs");

    return resolveGitCommonCacheDir(startDir, "pwa-icons-v1", null);
  } catch {
    return null;
  }
}

const appDir = dirname(dirname(fileURLToPath(import.meta.url)));

const publicDir = join(appDir, "public");

const faviconColorValues = {
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#ffba18",
  green: "#30a46c",
  teal: "#12a594",
  blue: "#0090ff",
  purple: "#8e4ec6",
  pink: "#d6409f",
};

const icons = [
  "icon-192.png",
  "icon-512.png",
  "icon-192-maskable.png",
  "icon-512-maskable.png",
  "apple-touch-icon.png",
];

const monochromeIcons = [
  { source: "icon-192.png", target: "icon-monochrome-192.png" },
  { source: "icon-512.png", target: "icon-monochrome-512.png" },
];

function parseHex(hex) {
  return [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
}

function outputFileName(file, color) {
  return file.replace(/\.png$/u, `-${color}.png`);
}

function tintTileIcon(data, colorRgb) {
  const output = Buffer.from(data);

  for (let index = 0; index < output.length; index += 4) {
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const alpha = data[index + 3];

    if (alpha === 0) continue;

    const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

    if (luma >= 245) continue;

    const maskAlpha = Math.round(
      255 * Math.sqrt((245 - luma) / 245) * (alpha / 255),
    );

    if (maskAlpha <= 0) continue;

    const ratio = maskAlpha / 255;
    output[index] = Math.round(colorRgb[0] * ratio + 255 * (1 - ratio));
    output[index + 1] = Math.round(colorRgb[1] * ratio + 255 * (1 - ratio));
    output[index + 2] = Math.round(colorRgb[2] * ratio + 255 * (1 - ratio));
    output[index + 3] = alpha;
  }

  return output;
}

function generatedManifest(baseManifest, color) {
  return Buffer.from(
    `${JSON.stringify(
      {
        ...baseManifest,
        icons: baseManifest.icons.map((icon) =>
          icon.purpose === "monochrome"
            ? icon
            : {
                ...icon,
                src: icon.src.replace(/\.png$/u, `-${color}.png`),
              },
        ),
      },
      null,
      2,
    )}\n`,
  );
}

function expectedOutputFiles() {
  const names = monochromeIcons.map((entry) => entry.target);

  for (const color of Object.keys(faviconColorValues)) {
    for (const file of icons) {
      names.push(outputFileName(file, color));
    }

    names.push(`manifest-${color}.webmanifest`);
  }

  return names.sort();
}

async function computeInputHash() {
  const inputFiles = [
    fileURLToPath(import.meta.url),
    join(publicDir, "manifest.webmanifest"),
    ...icons.map((file) => join(publicDir, file)),
  ];

  const contents = await Promise.all(
    inputFiles.map((filePath) => readFile(filePath)),
  );

  return sha256Hex(Buffer.concat(contents));
}

async function computeOutputHash(outputNames) {
  try {
    const buffers = await Promise.all(
      outputNames.map((name) => readFile(join(publicDir, name))),
    );

    return sha256Hex(Buffer.concat(buffers));
  } catch {
    return null;
  }
}

async function readFileStats(paths) {
  try {
    return await Promise.all(
      paths.map(async (filePath) => {
        const info = await stat(filePath);

        return [info.mtimeMs, info.size];
      }),
    );
  } catch {
    return null;
  }
}

function statsMatch(actual, expected) {
  if (
    actual === null ||
    !Array.isArray(expected) ||
    actual.length !== expected.length
  ) {
    return false;
  }

  for (let i = 0; i < actual.length; i += 1) {
    const a = actual[i];
    const b = expected[i];

    if (!Array.isArray(b) || a[0] !== b[0] || a[1] !== b[1]) {
      return false;
    }
  }

  return true;
}

export async function generatePwaIcons({
  checkOnly = false,
  exportBase = false,
  exportAllBase = false,
  scratchRoot = undefined,
} = {}) {
  if (exportBase || exportAllBase) {
    const { exportOmnyoBaseAssets } =
      await import("./export-omnyo-base-assets.mjs");

    await exportOmnyoBaseAssets({
      root: join(appDir, "..", ".."),
      selectedFamilies: exportAllBase
        ? ["root", "browser", "desktop", "mobile", "site"]
        : ["browser"],
      checkOnly,
      scratchRoot,
    });
  }

  const cacheDir = await resolveCacheDir(appDir);
  const outputNames = expectedOutputFiles();
  const repoRoot = join(appDir, "..", "..");

  const inputPaths = [
    fileURLToPath(import.meta.url),
    join(publicDir, "manifest.webmanifest"),
    ...icons.map((file) => join(publicDir, file)),
  ];

  const outputPaths = outputNames.map((name) => join(publicDir, name));

  const relApp = relative(repoRoot, appDir).replaceAll("\\", "/");

  const fastKey = sha256Hex(
    relApp && !relApp.startsWith("..") ? relApp : appDir,
  );

  const fastMetaPath =
    cacheDir !== null ? join(cacheDir, `${fastKey}-fast.json`) : null;

  if (fastMetaPath !== null) {
    try {
      const [fastRaw, currentInStats, currentOutStats] = await Promise.all([
        readFile(fastMetaPath, "utf8"),
        readFileStats(inputPaths),
        readFileStats(outputPaths),
      ]);

      const fast = JSON.parse(fastRaw);

      if (
        fast?.schema === 1 &&
        statsMatch(currentInStats, fast.inStats) &&
        statsMatch(currentOutStats, fast.outStats)
      ) {
        return;
      }
    } catch {}
  }

  const [inputHash, currentOutputHash] = await Promise.all([
    computeInputHash(),
    computeOutputHash(outputNames),
  ]);

  if (cacheDir !== null && currentOutputHash !== null) {
    const markerPath = join(cacheDir, `${inputHash}.sha256`);

    try {
      const expectedOutputHash = (await readFile(markerPath, "utf8")).trim();

      if (expectedOutputHash === currentOutputHash) {
        if (fastMetaPath !== null) {
          const [inStats, outStats] = await Promise.all([
            readFileStats(inputPaths),
            readFileStats(outputPaths),
          ]);

          if (inStats !== null && outStats !== null) {
            await atomicWriteFile(
              fastMetaPath,
              JSON.stringify({ schema: 1, inStats, outStats }),
            ).catch(() => undefined);
          }
        }

        return;
      }
    } catch {}
  }

  const { default: sharp } = await import("sharp");
  const mismatches = [];

  async function writeOrCheck(fileName, content) {
    const filePath = join(publicDir, fileName);

    const existing = await readFile(filePath).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });

    if (existing?.equals(content)) return;

    if (checkOnly) {
      mismatches.push(fileName);

      return;
    }

    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;

    try {
      await writeFile(temporaryPath, content);
      await rename(temporaryPath, filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }

  const baseManifest = JSON.parse(
    await readFile(join(publicDir, "manifest.webmanifest"), "utf8"),
  );

  const decodedIcons = new Map(
    await Promise.all(
      icons.map(async (file) => {
        const decoded = await sharp(join(publicDir, file))
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });

        return [file, decoded];
      }),
    ),
  );

  const tasks = [];

  for (const monochromeIcon of monochromeIcons) {
    const { data, info } = decodedIcons.get(monochromeIcon.source);
    const output = Buffer.from(data);

    for (let index = 0; index < output.length; index += 4) {
      const luma =
        0.2126 * data[index] +
        0.7152 * data[index + 1] +
        0.0722 * data[index + 2];

      const maskAlpha =
        luma >= 245
          ? 0
          : Math.round(
              255 * Math.sqrt((245 - luma) / 245) * (data[index + 3] / 255),
            );

      output[index] = 255;
      output[index + 1] = 255;
      output[index + 2] = 255;
      output[index + 3] = maskAlpha;
    }

    tasks.push(
      sharp(output, {
        raw: { width: info.width, height: info.height, channels: 4 },
      })
        .png()
        .toBuffer()
        .then((buf) => writeOrCheck(monochromeIcon.target, buf)),
    );
  }

  for (const [color, hex] of Object.entries(faviconColorValues)) {
    const colorRgb = parseHex(hex);

    for (const file of icons) {
      const { data, info } = decodedIcons.get(file);
      const output = tintTileIcon(data, colorRgb);

      tasks.push(
        sharp(output, {
          raw: { width: info.width, height: info.height, channels: 4 },
        })
          .png()
          .toBuffer()
          .then((buf) => writeOrCheck(outputFileName(file, color), buf)),
      );
    }

    tasks.push(
      writeOrCheck(
        `manifest-${color}.webmanifest`,
        generatedManifest(baseManifest, color),
      ),
    );
  }

  await Promise.all(tasks);

  if (mismatches.length > 0) {
    console.error(
      [
        "Generated PWA icon assets are out of date:",
        ...mismatches.map((fileName) => `  ${fileName}`),
        "Run `pnpm --filter @omnyo/app generate:pwa-icons`.",
      ].join("\n"),
    );
    process.exitCode = 1;

    return;
  }

  if (cacheDir !== null) {
    const verifiedOutputHash = await computeOutputHash(outputNames);

    if (verifiedOutputHash !== null) {
      await atomicWriteFile(
        join(cacheDir, `${inputHash}.sha256`),
        `${verifiedOutputHash}\n`,
      );

      if (fastMetaPath !== null) {
        const [inStats, outStats] = await Promise.all([
          readFileStats(inputPaths),
          readFileStats(outputPaths),
        ]);

        if (inStats !== null && outStats !== null) {
          await atomicWriteFile(
            fastMetaPath,
            JSON.stringify({ schema: 1, inStats, outStats }),
          ).catch(() => undefined);
        }
      }
    }
  }
}

const invokedPath = process.argv[1];

if (
  invokedPath &&
  import.meta.url === pathToFileURL(realpathSync(invokedPath)).href
) {
  const scratchIndex = process.argv.indexOf("--scratch-root");

  await generatePwaIcons({
    checkOnly: process.argv.includes("--check"),
    exportBase: process.argv.includes("--export-base"),
    exportAllBase: process.argv.includes("--export-all-base"),
    scratchRoot: scratchIndex >= 0 ? process.argv[scratchIndex + 1] : undefined,
  });
}
