import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const cacheManifestSchema = z.object({
  schema: z.literal(1),
  sourceKey: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
});

function isEnoent(error) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

const HELPER_SOURCE_FILES = [
  "helper/Package.swift",
  "helper/Package.resolved",
  "helper/Sources/LocalVoice/main.swift",
  "scripts/build-helper.mjs",
  "scripts/accept-helper.mjs",
];

const root = resolve(import.meta.dirname, "..");

const helper = fileURLToPath(new URL("../native/OmnyoLocalVoice", import.meta.url));

const destination = fileURLToPath(new URL("../dist/local-voice-native/", import.meta.url));

const isAppleSiliconMac = process.platform === "darwin" && process.arch === "arm64";

function cacheDirectoryForKey(sourceKey) {
  return join(homedir(), "Library", "Caches", "omnyo-local-voice-helper", sourceKey);
}

async function computeSourceKey() {
  const hash = createHash("sha256");
  hash.update("darwin-arm64\0");

  for (const relativePath of HELPER_SOURCE_FILES) {
    let bytes;

    try {
      bytes = await readFile(join(root, relativePath));
    } catch (error) {
      if (isEnoent(error)) {
        return null;
      }

      throw error;
    }

    hash.update(relativePath);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }

  return hash.digest("hex");
}

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verifyAcceptedBinary(filePath, { requireCodesign }) {
  const info = await lstat(filePath);

  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (process.platform !== "win32" && !(info.mode & 0o111))
  ) {
    throw new Error("native/OmnyoLocalVoice is missing. Run pnpm build:helper.");
  }

  const bytes = await readFile(filePath);

  if (requireCodesign) {
    if (process.getuid && info.uid !== process.getuid()) {
      throw new Error("Cached OmnyoLocalVoice binary is not owned by the current user.");
    }

    // Refuse helpers that baked a developer or worktree home directory path into the binary.
    if (bytes.includes(homedir())) {
      throw new Error("OmnyoLocalVoice binary embeds this machine's home folder.");
    }

    const signature = spawnSync("/usr/bin/codesign", ["--verify", "--strict", filePath], {
      stdio: "ignore",
      timeout: 10_000,
    });

    if (signature.status !== 0) {
      throw new Error("OmnyoLocalVoice code signature verification failed.");
    }
  }

  return { bytes: bytes.length, sha256: sha256Hex(bytes) };
}

async function tryReadValidCacheEntry(sourceKey) {
  if (process.env.OMNYO_LOCAL_VOICE_DISABLE_CACHE === "1") {
    return null;
  }

  const cacheDir = cacheDirectoryForKey(sourceKey);
  const manifestPath = join(cacheDir, "manifest.json");
  const binaryPath = join(cacheDir, "OmnyoLocalVoice");

  try {
    const manifestInfo = await lstat(manifestPath);

    if (!manifestInfo.isFile() || manifestInfo.isSymbolicLink()) {
      return null;
    }

    const parsed = cacheManifestSchema.safeParse(JSON.parse(await readFile(manifestPath, "utf8")));

    if (!parsed.success || parsed.data.sourceKey !== sourceKey) {
      return null;
    }

    const verified = await verifyAcceptedBinary(binaryPath, { requireCodesign: true });

    if (verified.bytes !== parsed.data.bytes || verified.sha256 !== parsed.data.sha256) {
      return null;
    }

    return binaryPath;
  } catch {
    return null;
  }
}

async function writeCacheEntry(sourceKey, sourceBinaryPath) {
  if (process.env.OMNYO_LOCAL_VOICE_DISABLE_CACHE === "1") {
    return null;
  }

  const verified = await verifyAcceptedBinary(sourceBinaryPath, { requireCodesign: true });
  const cacheDir = cacheDirectoryForKey(sourceKey);
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });

  const id = randomUUID();
  const tempBinary = join(cacheDir, `.OmnyoLocalVoice.${id}`);
  const tempManifest = join(cacheDir, `.manifest.${id}.json`);
  const targetBinary = join(cacheDir, "OmnyoLocalVoice");
  const targetManifest = join(cacheDir, "manifest.json");

  try {
    await copyFile(sourceBinaryPath, tempBinary);
    await chmod(tempBinary, 0o755);
    await rename(tempBinary, targetBinary);

    const manifest = {
      schema: 1,
      sourceKey,
      sha256: verified.sha256,
      bytes: verified.bytes,
    };

    await writeFile(tempManifest, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
    await rename(tempManifest, targetManifest);
  } finally {
    await rm(tempBinary, { force: true });
    await rm(tempManifest, { force: true });
  }

  return {
    cacheDir,
    binaryPath: targetBinary,
    sha256: verified.sha256,
    bytes: verified.bytes,
  };
}

async function stageBinaryToDist(sourcePath) {
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  await copyFile(sourcePath, join(destination, "OmnyoLocalVoice"));
  await chmod(join(destination, "OmnyoLocalVoice"), 0o755);
}

function runNodeScript(relativeScriptPath) {
  const result = spawnSync(process.execPath, [join(root, relativeScriptPath)], {
    cwd: root,
    stdio: "inherit",
  });

  if (result.status !== 0) {
    throw new Error(`Dictation by Paraspeech helper step failed: ${relativeScriptPath}`);
  }
}

async function statOrNull(filePath) {
  try {
    return await lstat(filePath);
  } catch (error) {
    if (isEnoent(error)) {
      return null;
    }

    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === "--seed-cache") {
    if (!isAppleSiliconMac) {
      throw new Error("--seed-cache is only supported on macOS Apple silicon.");
    }

    if (args.length !== 2 || !args[1]) {
      throw new Error("Usage: node scripts/stage-assets.mjs --seed-cache <binaryPath>");
    }

    const sourceKey = await computeSourceKey();

    if (sourceKey === null) {
      throw new Error("Cannot seed helper cache because helper source files are missing.");
    }

    const seeded = await writeCacheEntry(sourceKey, resolve(args[1]));

    console.log(JSON.stringify({ seeded: true, sourceKey, ...seeded }));

    return;
  }

  const localInfo = await statOrNull(helper);

  if (localInfo !== null) {
    await verifyAcceptedBinary(helper, { requireCodesign: false });
    await stageBinaryToDist(helper);

    if (isAppleSiliconMac) {
      const sourceKey = await computeSourceKey();

      if (sourceKey !== null && (await tryReadValidCacheEntry(sourceKey)) === null) {
        try {
          await writeCacheEntry(sourceKey, helper);
        } catch {
          // Best-effort cache population must not break an explicit local native/OmnyoLocalVoice staging.
        }
      }
    }

    return;
  }

  if (!isAppleSiliconMac) {
    await rm(destination, { recursive: true, force: true });

    return;
  }

  const sourceKey = await computeSourceKey();

  if (sourceKey === null) {
    throw new Error("native/OmnyoLocalVoice is missing and helper source files are unavailable.");
  }

  const cachedBinary = await tryReadValidCacheEntry(sourceKey);

  if (cachedBinary !== null) {
    await stageBinaryToDist(cachedBinary);

    return;
  }

  runNodeScript("scripts/build-helper.mjs");
  runNodeScript("scripts/accept-helper.mjs");
  await verifyAcceptedBinary(helper, { requireCodesign: true });
  await writeCacheEntry(sourceKey, helper);
  await stageBinaryToDist(helper);
}

await main();
