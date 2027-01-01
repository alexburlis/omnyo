import type { EncodedAsset } from "./preview-assets.js";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { rankAcceptedAssetEncodings } from "../../asset-content-encoding.js";

const brotli = promisify(brotliCompress);

const gzipAsync = promisify(gzip);

const encodings = [
  {
    encoding: "br",
    compress: (body: Buffer) =>
      brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
  },
  {
    encoding: "gzip",
    compress: (body: Buffer) => gzipAsync(body, { level: 4 }),
  },
];

export async function encodePreviewAsset(
  bytes: Buffer,
  acceptEncoding: string | undefined,
  upstream: Headers,
  response: Headers,
  cached?: EncodedAsset,
) {
  if (
    bytes.length < 1024 ||
    upstream.has("content-range") ||
    upstream.has("location") ||
    /\bno-transform\b/iu.test(upstream.get("cache-control") ?? "") ||
    !/^(?:text\/(?:javascript|css)|application\/javascript)(?:;|$)/iu.test(
      upstream.get("content-type") ?? "",
    )
  )
    return bytes;

  response.append("vary", "Accept-Encoding");
  const candidate = rankAcceptedAssetEncodings(acceptEncoding, encodings)[0];

  if (!candidate) return bytes;

  const compressed =
    cached?.encoding === candidate.encoding
      ? cached.bytes
      : await candidate.compress(bytes).catch(() => bytes);

  if (compressed.length >= bytes.length) return bytes;
  response.set("content-encoding", candidate.encoding);

  return compressed;
}
