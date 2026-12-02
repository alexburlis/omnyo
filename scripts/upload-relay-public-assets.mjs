#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_RELAY_URL = "https://omnyo.link";

const DEFAULT_CONCURRENCY = 8;

const MAX_CONCURRENCY = 32;

const MAX_RETRIES = 2;

const ENTRY_SCRIPT_RE =
  /<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']\/assets\/([^"'?#]+\.js)["'][^>]*>/u;

export function parseUploadArgs(argv, env = process.env) {
  let distDir = null;
  let tarballPath = null;
  let relayUrl = env.OMNYO_RELAY_ASSET_UPLOAD_URL || DEFAULT_RELAY_URL;
  let concurrency = DEFAULT_CONCURRENCY;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--dist") {
      distDir = argv[i + 1] ?? null;
      i += 1;
      continue;
    }

    if (arg === "--tarball") {
      tarballPath = argv[i + 1] ?? null;
      i += 1;
      continue;
    }

    if (arg === "--relay-url") {
      relayUrl = argv[i + 1] ?? "";
      i += 1;
      continue;
    }

    if (arg === "--concurrency") {
      concurrency = Number(argv[i + 1]);
      i += 1;
      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  if ((distDir === null) === (tarballPath === null)) {
    throw new Error("Specify exactly one of --dist <dir> or --tarball <file>");
  }

  let origin;

  try {
    origin = new URL(relayUrl).origin;
  } catch {
    throw new Error(`Invalid --relay-url: ${relayUrl}`);
  }

  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
    throw new Error(`--concurrency must be an integer between 1 and ${MAX_CONCURRENCY}`);
  }

  return {
    distDir: distDir === null ? null : resolve(distDir),
    tarballPath: tarballPath === null ? null : resolve(tarballPath),
    relayUrl: origin,
    concurrency,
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

function collectDistManifest(distDir) {
  const indexPath = join(distDir, "index.html");

  if (!existsSync(indexPath)) {
    throw new Error(`Missing ${indexPath}`);
  }

  const indexHtml = readFileSync(indexPath, "utf8");
  const entryMatch = ENTRY_SCRIPT_RE.exec(indexHtml);

  if (entryMatch === null || entryMatch[1] === undefined) {
    throw new Error(`Could not find /assets/*.js entry script in ${indexPath}`);
  }

  const entryAsset = entryMatch[1];
  const assetsDir = join(distDir, "assets");

  if (!existsSync(assetsDir)) {
    throw new Error(`Missing ${assetsDir}`);
  }

  const files = readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isShippableAsset(entry.name))
    .map((entry) => entry.name)
    .sort();

  if (!files.includes(entryAsset)) {
    throw new Error(`Entry asset ${entryAsset} not found in ${assetsDir}`);
  }

  return { entryAsset, files, assetsDir };
}

async function fetchWithRetry(url, init, retries = MAX_RETRIES) {
  let attempt = 0;

  while (true) {
    attempt += 1;

    try {
      const response = await fetch(url, init);

      if (response.status >= 500 && attempt <= retries + 1) {
        await response.body?.cancel().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 150 * attempt));
        continue;
      }

      return response;
    } catch (error) {
      if (attempt > retries + 1) throw error;

      await new Promise((r) => setTimeout(r, 150 * attempt));
    }
  }
}

async function readErrorBody(response) {
  try {
    return (await response.text()).slice(0, 300);
  } catch {
    return "";
  }
}

export async function uploadRelayPublicAssets({
  distDir = null,
  tarballPath = null,
  relayUrl = DEFAULT_RELAY_URL,
  concurrency = DEFAULT_CONCURRENCY,
  env = process.env,
}) {
  const token = env.PUBLIC_ASSET_UPLOAD_TOKEN?.trim() ?? "";

  if (token.length === 0) {
    throw new Error("PUBLIC_ASSET_UPLOAD_TOKEN is required in the environment");
  }

  const normalizedOrigin = new URL(relayUrl).origin;
  let tempDir = null;

  try {
    let resolvedDist = distDir === null ? null : resolve(distDir);

    if (tarballPath !== null) {
      tempDir = mkdtempSync(join(tmpdir(), "omnyo-relay-assets-"));
      execFileSync(
        "tar",
        ["-xf", resolve(tarballPath), "-C", tempDir, "package/app/dist"],
        { stdio: "pipe" },
      );
      resolvedDist = join(tempDir, "package", "app", "dist");
    }

    if (resolvedDist === null) {
      throw new Error("Missing distDir or tarballPath");
    }

    const { entryAsset, files, assetsDir } = collectDistManifest(resolvedDist);
    const authHeader = `Bearer ${token}`;

    const missingResponse = await fetchWithRetry(
      `${normalizedOrigin}/api/internal/public-assets/missing`,
      {
        method: "POST",
        headers: {
          authorization: authHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ files }),
      },
    );

    if (!missingResponse.ok) {
      const detail = await readErrorBody(missingResponse);

      throw new Error(
        `Missing-assets query failed (${missingResponse.status}): ${detail}`,
      );
    }

    const missingData = await missingResponse.json();
    const missing = Array.isArray(missingData.missing) ? missingData.missing : [];

    let cursor = 0;

    async function worker() {
      while (cursor < missing.length) {
        const index = cursor;
        cursor += 1;
        const filename = missing[index];

        if (filename === undefined) continue;

        const filePath = join(assetsDir, filename);
        const brPath = `${filePath}.br`;
        const useBr = existsSync(brPath);
        const payload = readFileSync(useBr ? brPath : filePath);

        const headers = {
          authorization: authHeader,
          "content-type": "application/octet-stream",
        };

        if (useBr) {
          headers["x-omnyo-precompressed"] = "br";
        }

        const putResponse = await fetchWithRetry(
          `${normalizedOrigin}/api/internal/public-assets/files/${encodeURIComponent(filename)}`,
          {
            method: "PUT",
            headers,
            body: payload,
          },
        );

        if (!putResponse.ok) {
          const detail = await readErrorBody(putResponse);

          throw new Error(
            `Asset upload failed for ${filename} (${putResponse.status}): ${detail}`,
          );
        }

        await putResponse.body?.cancel().catch(() => undefined);
      }
    }

    const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, missing.length));

    if (missing.length > 0) {
      await Promise.all(
        Array.from({ length: workerCount }, () => worker()),
      );
    }

    const commitResponse = await fetchWithRetry(
      `${normalizedOrigin}/api/internal/public-assets/manifests`,
      {
        method: "POST",
        headers: {
          authorization: authHeader,
          "content-type": "application/json",
        },
        body: JSON.stringify({ entryAsset, files }),
      },
    );

    if (!commitResponse.ok) {
      const detail = await readErrorBody(commitResponse);

      throw new Error(
        `Manifest commit failed for ${entryAsset} (${commitResponse.status}): ${detail}`,
      );
    }

    const committed = await commitResponse.json();

    return {
      relayUrl: normalizedOrigin,
      entryAsset,
      totalFiles: files.length,
      uploadedFiles: missing.length,
      skippedFiles: files.length - missing.length,
      manifestCount: committed.manifestCount,
    };
  } finally {
    if (tempDir !== null) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

async function main() {
  const options = parseUploadArgs(process.argv.slice(2));
  const summary = await uploadRelayPublicAssets(options);

  process.stdout.write(`${JSON.stringify(summary)}\n`);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
