import { createHash, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

export const hotCommit = z.string().regex(/^[0-9a-f]{40}$/u);

const sha256 = z.string().regex(/^[0-9a-f]{64}$/u);

const asset = z.strictObject({
  sourceCommit: hotCommit,
  digest: sha256,
  size: z
    .number()
    .int()
    .positive()
    .max(96 * 1024 * 1024),
});

export const publicHotManifest = z
  .strictObject({
    schema: z.literal(1),
    baseCommit: hotCommit,
    compatibilityHash: sha256,
    sourceCommit: hotCommit,
    sequence: z.number().int().positive(),
    web: asset.nullable(),
    plugins: z
      .array(
        asset.extend({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/u) }),
      )
      .max(256),
  })
  .refine(
    (value) =>
      new Set(value.plugins.map((plugin) => plugin.id)).size ===
      value.plugins.length,
    "Duplicate hot plugin",
  );

export type PublicHotManifest = z.infer<typeof publicHotManifest>;

export type PublicHotAsset = z.infer<typeof asset>;

export function hotDigest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function hotMessage(value: PublicHotManifest) {
  return Buffer.from(
    "omnyo-public-hot-v1\n" + JSON.stringify(publicHotManifest.parse(value)),
  );
}

export function verifyHotManifest(
  value: unknown,
  baseCommit: string,
  keys: readonly KeyObject[],
) {
  const { manifest, signature } = z
    .strictObject({
      manifest: publicHotManifest,
      signature: z.string().length(88).base64(),
    })
    .parse(value);

  const bytes = hotMessage(manifest);

  if (
    manifest.baseCommit !== baseCommit ||
    !keys.some(
      (key) =>
        key.asymmetricKeyType === "ed25519" &&
        verify(null, bytes, key, Buffer.from(signature, "base64")),
    )
  )
    throw new Error("Untrusted public hot update");

  return manifest;
}

export const publicHotTag = "public-hot";

export const publicHotRepository = "alexburlis/omnyo";

export function hotPointerName(base: string) {
  return hotCommit.parse(base) + ".json";
}

export function hotAssetName(digest: string) {
  return sha256.parse(digest) + ".json.gz";
}

async function download(name: string, limit: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(90_000);

  const response = await fetch(
    "https://github.com/" +
      publicHotRepository +
      "/releases/download/" +
      publicHotTag +
      "/" +
      name,
    {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      cache: "no-store",
      credentials: "omit",
    },
  );

  if (response.status === 404) {
    await response.body?.cancel();

    return null;
  }

  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > limit
  ) {
    await response.body?.cancel();
    throw new Error("Public hot download failed (" + response.status + ")");
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;

  for (;;) {
    const part = await reader.read();

    if (part.done) break;
    length += part.value.byteLength;

    if (length > limit) {
      await reader.cancel();
      throw new Error("Oversized public hot update");
    }

    chunks.push(part.value);
  }

  return Buffer.concat(chunks, length);
}

export async function fetchHotManifest(
  base: string,
  keys: readonly KeyObject[],
  signal?: AbortSignal,
) {
  const data = await download(hotPointerName(base), 256 * 1024, signal);

  return data === null
    ? null
    : verifyHotManifest(JSON.parse(data.toString("utf8")), base, keys);
}

export async function fetchHotAsset(ref: PublicHotAsset, signal?: AbortSignal) {
  const data = await download(hotAssetName(ref.digest), ref.size, signal);

  if (!data || data.length !== ref.size || hotDigest(data) !== ref.digest)
    throw new Error("Invalid public hot asset");

  return data;
}
