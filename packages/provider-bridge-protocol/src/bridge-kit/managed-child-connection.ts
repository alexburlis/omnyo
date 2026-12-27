import { StringDecoder } from "node:string_decoder";

export interface StderrTailCollectorOptions {
  maxChunks?: number;
  maxLineBytes?: number;
  maxBytes?: number;
  mirrorPrefix?: string;
  onChunk?: (text: string) => void;
}

export interface StderrTailCollector {
  formatTail: () => string;
  chunks: () => readonly string[];
  append: (text: string) => void;
}

function utf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";

  if (Buffer.byteLength(text) <= maxBytes) return text;
  const bytes = Buffer.from(text);
  let offset = bytes.length - maxBytes;

  while (offset < bytes.length && (bytes[offset]! & 0xc0) === 0x80) offset++;

  return bytes.toString("utf8", offset);
}

export function createStderrTailCollector(
  stream: NodeJS.ReadableStream | null | undefined,
  options: StderrTailCollectorOptions = {},
): StderrTailCollector {
  const maxChunks = options.maxChunks ?? 40;
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const maxLineBytes = Math.min(options.maxLineBytes ?? 64 * 1024, maxBytes);
  const ring: string[] = [];
  let partialLine = "";

  let totalBytes = 0;

  function addChunk(chunks: string[], size: number, chunk: string): number {
    size += Buffer.byteLength(chunk) + (chunks.length > 0 ? 1 : 0);
    chunks.push(chunk);

    while (chunks.length > maxChunks || size > maxBytes) {
      const removed = chunks.shift();

      if (removed === undefined) break;
      size -= Buffer.byteLength(removed) + (chunks.length > 0 ? 1 : 0);
    }

    return size;
  }

  const append = (text: string): void => {
    const clipped = utf8Tail(text.trim(), maxLineBytes);

    if (!clipped) return;
    totalBytes = addChunk(ring, totalBytes, clipped);

    if (options.mirrorPrefix !== undefined) {
      process.stderr.write(`${options.mirrorPrefix}${clipped}\n`);
    }

    options.onChunk?.(clipped);
  };

  if (stream) {
    const decoder = new StringDecoder("utf8");

    const flushChunk = (text: string): void => {
      const lines = (partialLine + text).split(/\r\n|\r(?!$)|\n/u);
      partialLine = utf8Tail(lines.pop() ?? "", maxLineBytes);

      for (const line of lines) {
        append(line);
      }
    };

    stream.on("data", (chunk: Buffer | string) => {
      flushChunk(typeof chunk === "string" ? chunk : decoder.write(chunk));
    });
    stream.on("end", () => {
      const tail = (partialLine + decoder.end()).replace(/\r$/u, "");
      partialLine = "";

      if (tail) {
        append(tail);
      }
    });
  }

  const currentChunks = (): readonly string[] => {
    const partial = partialLine.replace(/\r$/u, "").trim();

    const chunks = [...ring];

    if (partial) addChunk(chunks, totalBytes, partial);

    return chunks;
  };

  return {
    append,
    chunks: currentChunks,
    formatTail: () => currentChunks().join("\n"),
  };
}
