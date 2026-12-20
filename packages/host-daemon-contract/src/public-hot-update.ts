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

export const hotRuntimeAsset = asset.extend({
  size: z
    .number()
    .int()
    .positive()
    .max(32 * 1024 * 1024),
  nodeAbi: z.string().min(1),
  protocolVersion: z.number().int().positive(),
  runtimeCompatHash: sha256,
});

const hotPluginAsset = asset.extend({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/u),
});

const baseManifestFields = {
  baseCommit: hotCommit,
  compatibilityHash: sha256,
  sourceCommit: hotCommit,
  sequence: z.number().int().positive(),
  slot: z.union([z.literal(0), z.literal(1)]),
  web: asset.nullable(),
  plugins: z.array(hotPluginAsset).max(256),
};

const uniquePlugins = (value: { plugins: readonly { id: string }[] }) =>
  new Set(value.plugins.map((plugin) => plugin.id)).size ===
  value.plugins.length;

export const publicHotManifestV1 = z
  .strictObject({
    schema: z.literal(1),
    ...baseManifestFields,
  })
  .refine(uniquePlugins, "Duplicate hot plugin");

export const publicHotManifestV2 = z
  .strictObject({
    schema: z.literal(2),
    ...baseManifestFields,
    runtime: hotRuntimeAsset.nullable(),
  })
  .refine(uniquePlugins, "Duplicate hot plugin");

export const publicHotManifest = z.union([
  publicHotManifestV1,
  publicHotManifestV2,
]);

export type PublicHotManifest = z.infer<typeof publicHotManifest>;

export type PublicHotAsset = z.infer<typeof asset>;

export type PublicHotRuntimeAsset = z.infer<typeof hotRuntimeAsset>;

export function hotDigest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function hotMessage(value: PublicHotManifest) {
  const parsed = publicHotManifest.parse(value);

  const prefix =
    parsed.schema === 2 ? "omnyo-public-hot-v2\n" : "omnyo-public-hot-v1\n";

  return Buffer.from(prefix + JSON.stringify(parsed));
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

export function hotPointerName(base: string, slot: 0 | 1 = 0) {
  return hotCommit.parse(base) + (slot === 0 ? ".json" : ".next.json");
}

export function nextHotSlot(previous: PublicHotManifest | null) {
  return previous?.slot === 0 ? 1 : 0;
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

export async function fetchHotPointers(
  base: string,
  keys: readonly KeyObject[],
  signal?: AbortSignal,
) {
  return Promise.all(
    ([0, 1] as const).map(async (slot) => {
      const data = await download(
        hotPointerName(base, slot),
        256 * 1024,
        signal,
      );

      if (data === null) return null;

      const manifest = verifyHotManifest(
        JSON.parse(data.toString("utf8")),
        base,
        keys,
      );

      if (manifest.slot !== slot)
        throw new Error("Incorrect public hot pointer slot");

      return manifest;
    }),
  );
}

export function currentHotManifest(
  pointers: readonly (PublicHotManifest | null)[],
) {
  const [first, second] = pointers;

  if (!first) return second ?? null;

  if (!second) return first;

  if (first.sequence === second.sequence)
    throw new Error("Conflicting public hot generation");

  return first.sequence > second.sequence ? first : second;
}

export async function fetchHotManifest(
  base: string,
  keys: readonly KeyObject[],
  signal?: AbortSignal,
) {
  return currentHotManifest(await fetchHotPointers(base, keys, signal));
}

export async function fetchHotAsset(ref: PublicHotAsset, signal?: AbortSignal) {
  const data = await download(hotAssetName(ref.digest), ref.size, signal);

  if (!data || data.length !== ref.size || hotDigest(data) !== ref.digest)
    throw new Error("Invalid public hot asset");

  return data;
}
