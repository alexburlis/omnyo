import { createHash, verify } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { hostArtifactVerificationKeys } from "../../packages/host-daemon-contract/src/host-artifact-signature.ts";

export const hostedTag = "hosted-assets";

const limit = 128 * 1024 * 1024;

export const checksum = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");

export function bundleName(app, commit) {
  if (
    !["omnyo-landing", "omnyo-demo"].includes(app) ||
    !/^[a-f0-9]{40}$/u.test(commit)
  )
    throw new Error("Invalid hosted artifact identity");

  return app + "-" + commit + ".bin";
}

export function message(app, commit, hash) {
  if (!/^[a-f0-9]{64}$/u.test(hash))
    throw new Error("Invalid hosted artifact digest");

  return Buffer.from(
    "omnyo-hosted-v1\n" + bundleName(app, commit) + "\n" + hash,
  );
}

export function verifyBundle(
  app,
  commit,
  bytes,
  keys = hostArtifactVerificationKeys(),
) {
  if (bytes.length <= 64 || bytes.length > limit)
    throw new Error("Invalid hosted bundle size");
  const payload = bytes.subarray(64);
  const subject = message(app, commit, checksum(payload));

  if (!keys.some((key) => verify(null, subject, key, bytes.subarray(0, 64))))
    throw new Error("Invalid hosted bundle signature");

  return payload;
}

export function decodeFiles(payload, app) {
  const files = JSON.parse(
    gunzipSync(payload, { maxOutputLength: 256 * 1024 * 1024 }),
  );

  if (
    !Array.isArray(files) ||
    files.length > 10000 ||
    !files.some(
      ([path]) =>
        path ===
        (app === "omnyo-landing" ? "server/server-entry.js" : "index.html"),
    )
  )
    throw new Error("Incomplete hosted files");
  const names = new Set();

  for (const [path, data] of files) {
    if (
      typeof path !== "string" ||
      path
        .split("/")
        .some(
          (part) =>
            !part ||
            part === "." ||
            part === ".." ||
            part.startsWith(".env") ||
            /[\\:\x00-\x1f]/u.test(part),
        ) ||
      /\.map(?:\.(?:br|gz))?$/u.test(path) ||
      names.has(path) ||
      typeof data !== "string"
    )
      throw new Error("Unsafe hosted file");
    names.add(path);
  }

  return files;
}

export async function materialize(payload, output, app) {
  const files = decodeFiles(payload, app);
  await mkdir(output);

  for (const [name, data] of files) {
    const path = join(output, name);
    await mkdir(dirname(path), { recursive: true, mode: 0o755 });
    await writeFile(path, Buffer.from(data, "base64"), {
      flag: "wx",
      mode: 0o644,
    });
  }
}

export async function downloadBundle(app, commit, request = fetch) {
  const url =
    "https://github.com/alexburlis/omnyo/releases/download/" +
    hostedTag +
    "/" +
    bundleName(app, commit);

  const response = await request(url, { signal: AbortSignal.timeout(90000) });

  if (!response.ok)
    throw new Error("Hosted asset unavailable: " + response.status);
  const chunks = [];
  let size = 0;

  for await (const chunk of response.body) {
    size += chunk.length;

    if (size > limit) throw new Error("Oversized hosted asset");
    chunks.push(chunk);
  }

  return verifyBundle(app, commit, Buffer.concat(chunks));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , app, revisionPath, output] = process.argv;
  const commit = (await readFile(revisionPath, "utf8")).trim();
  const payload = await downloadBundle(app, commit);
  await materialize(payload, output, app);
}
