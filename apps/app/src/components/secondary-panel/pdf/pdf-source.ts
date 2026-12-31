import type { PdfFilePreview } from "@omnyo/client-core";

export type Source = Pick<
  PdfFilePreview,
  "bytes" | "sizeBytes" | "url" | "etag"
> & {
  headers: [string, string][];
};

const BLOCK = 4096;

const BULK = 512 * 1024;

const CACHE_BYTES = 4 * 1024 * 1024;

declare const FileReaderSync: new () => {
  readAsArrayBuffer(blob: Blob): ArrayBuffer;
};

function readRange(file: Source, start: number, end: number) {
  // INVARIANT: FPDF_FILEACCESS calls GetBlock synchronously, only in a dedicated worker.
  const request = new XMLHttpRequest();
  request.open("GET", file.url, false);
  request.responseType = "blob";

  for (const [name, value] of file.headers)
    request.setRequestHeader(name, value);
  request.setRequestHeader("Range", `bytes=${start}-${end}`);
  request.setRequestHeader("Cache-Control", "no-cache");
  request.send();
  const body: unknown = request.response;

  if (
    request.status !== 206 ||
    request
      .getResponseHeader("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase() !== "application/pdf" ||
    request.getResponseHeader("content-range") !==
      `bytes ${start}-${end}/${file.sizeBytes}` ||
    !file.etag ||
    request.getResponseHeader("etag") !== file.etag ||
    !(body instanceof Blob) ||
    body.size !== end - start + 1
  )
    throw new Error(
      "The PDF changed or could not be read. Refresh the preview.",
    );

  return new Uint8Array(new FileReaderSync().readAsArrayBuffer(body));
}

/** Only call on owned, single-use buffers. Older engines reclaim them during GC. */
export function releaseBuffer(buffer: ArrayBufferLike) {
  if ("transfer" in buffer && typeof buffer.transfer === "function")
    buffer.transfer(0);
}

/** Each range read returns a fresh buffer owned by this reader. */
export function pdfReader(file: Source, read = readRange) {
  const cache = new Map<number, Uint8Array>();

  return (offset: number, destination: Uint8Array) => {
    if (offset < 0 || offset + destination.length > file.sizeBytes)
      throw new RangeError("Invalid PDF offset");
    let written = 0;

    while (written < destination.length) {
      const cursor = offset + written;
      const start = Math.floor(cursor / BLOCK) * BLOCK;
      let block: Uint8Array = file.bytes;
      let local = cursor;

      // INVARIANT: Keep small cross-reference tables in the LRU across PDFium reopens.
      const bulk =
        cursor >= file.bytes.length &&
        destination.length - written >= BLOCK * 4;

      if (bulk) {
        const length = Math.min(BULK, destination.length - written);
        block = read(file, cursor, cursor + length - 1);
        local = 0;
      } else if (cursor >= file.bytes.length) {
        local = cursor - start;
        block =
          cache.get(start) ??
          read(file, start, Math.min(start + BLOCK, file.sizeBytes) - 1);
        cache.delete(start);
        cache.set(start, block);

        if (cache.size > CACHE_BYTES / BLOCK)
          cache.delete(cache.keys().next().value!);
      }

      const chunk = block.subarray(local, local + destination.length - written);

      if (!chunk.length) throw new Error("Truncated PDF");
      destination.set(chunk, written);
      written += chunk.length;

      if (bulk) releaseBuffer(block.buffer);
    }
  };
}

/**
 * Recognize only a complete, flat image dictionary ending at this exact
 * stream offset. Anything ambiguous (nested values, escaped names, indirect
 * lengths, filters with parameters, etc.) takes the ordinary read path.
 */
export function isImageStream(prefix: Uint8Array, size: number) {
  const header = new TextDecoder("latin1").decode(prefix);
  const from = header.lastIndexOf("<<");

  if (from < 0 || !/\d+\s+\d+\s+obj\s*$/.test(header.slice(0, from)))
    return false;
  const object = header.slice(from);
  const match = /^<<([^<>]*)>>\s*stream\r?\n$/.exec(object);

  if (!match) return false;
  const entries = new Map<string, string>();
  const token = /\s*\/([a-zA-Z0-9]+)\s*(\/[a-zA-Z0-9]+|\d+|true|false)/y;
  const dict = match[1]!.trim();

  while (token.lastIndex < dict.length) {
    const pair = token.exec(dict);

    if (!pair || entries.has(pair[1]!)) return false;
    entries.set(pair[1]!, pair[2]!);
  }

  return (
    entries.get("Type") === "/XObject" &&
    entries.get("Subtype") === "/Image" &&
    entries.get("Length") === String(size) &&
    Number(entries.get("Width")) > 0 &&
    Number(entries.get("Height")) > 0
  );
}
