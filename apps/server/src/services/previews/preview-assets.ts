export interface EncodedAsset {
  encoding: string;
  bytes: Buffer;
}

// SAFETY: Rewritten URLs are capability-specific. Always revalidate through the host before serving cached bytes.
interface Asset {
  accessId: string;
  etag: string;
  bytes: Buffer;
  headers: Headers;
  encoded?: EncodedAsset;
}

function assetSize(entry: Asset) {
  return entry.bytes.length + (entry.encoded?.bytes.length ?? 0);
}

const MAX_BYTES = 32 * 1024 * 1024;

const MAX_ENTRIES = 128;

export function assetKey(
  accessId: string,
  method: string,
  path: string,
  headers: [string, string][],
) {
  if (
    method !== "GET" ||
    path.includes("?") ||
    !/-[\w-]{8,64}\.(?:js|css)$/u.test(path) ||
    headers.some(([name]) => name !== "accept" && name !== "accept-language")
  )
    return null;

  return JSON.stringify([accessId, path, headers]);
}

export class PreviewAssets {
  private entries = new Map<string, Asset>();
  private size = 0;

  get(key: string | null) {
    return key === null ? undefined : this.entries.get(key);
  }

  private remove(key: string) {
    const entry = this.entries.get(key);

    if (!entry) return;
    this.size -= assetSize(entry);
    this.entries.delete(key);
  }

  rememberEncoding(key: string, original: Buffer, encoded: EncodedAsset) {
    const entry = this.entries.get(key);

    // INVARIANT: Compression can outlive the grant or a replacement body. Never resurrect an entry or evict another to save a variant.
    if (
      !entry ||
      entry.bytes !== original ||
      encoded.bytes.length >= original.length
    )
      return;

    const size =
      this.size - (entry.encoded?.bytes.length ?? 0) + encoded.bytes.length;

    if (size > MAX_BYTES) return;
    entry.encoded = encoded;
    this.size = size;
  }

  forget(accessId: string) {
    for (const [key, entry] of this.entries)
      if (entry.accessId === accessId) this.remove(key);
  }

  update(
    key: string,
    accessId: string,
    status: number,
    headers: Headers,
    bytes: Buffer,
  ) {
    const previous = this.entries.get(key);
    this.remove(key);
    const etag = headers.get("etag");

    if (
      status !== 200 ||
      !etag ||
      !/^(?:W\/)?"[^"]*"$/u.test(etag) ||
      bytes.length > MAX_BYTES ||
      headers.has("location") ||
      /no-store|private/iu.test(headers.get("cache-control") ?? "") ||
      (headers.get("vary") ?? "")
        .split(",")
        .some(
          (name) =>
            ![
              "",
              "origin",
              "accept",
              "accept-language",
              "accept-encoding",
            ].includes(name.trim().toLowerCase()),
        ) ||
      !/^(?:text\/(?:javascript|css)|application\/javascript)(?:;|$)/iu.test(
        headers.get("content-type") ?? "",
      )
    )
      return;
    const entry: Asset = { accessId, etag, bytes, headers };

    if (previous?.bytes === bytes && previous.encoded)
      entry.encoded = previous.encoded;
    this.entries.set(key, entry);
    this.size += assetSize(entry);

    while (this.size > MAX_BYTES || this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next();

      if (oldest.done) break;
      this.remove(oldest.value);
    }
  }
}
