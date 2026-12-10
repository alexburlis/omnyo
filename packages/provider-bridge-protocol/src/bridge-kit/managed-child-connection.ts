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

export function createStderrTailCollector(
  stream: NodeJS.ReadableStream | null | undefined,
  options: StderrTailCollectorOptions = {},
): StderrTailCollector {
  const maxChunks = options.maxChunks ?? 40;
  const maxLineBytes = options.maxLineBytes ?? 64 * 1024;
  const maxBytes = options.maxBytes ?? 64 * 1024;
  const ring: string[] = [];
  let totalBytes = 0;
  let partialLine = "";

  const append = (text: string): void => {
    const trimmed = text.trim();

    if (!trimmed) return;

    const clipped =
      Buffer.byteLength(trimmed) > maxLineBytes
        ? `${Buffer.from(trimmed).subarray(0, maxLineBytes).toString("utf8")}…`
        : trimmed;

    ring.push(clipped);
    totalBytes += Buffer.byteLength(clipped);

    while (ring.length > maxChunks || totalBytes > maxBytes) {
      const removed = ring.shift();

      if (removed === undefined) break;
      totalBytes -= Buffer.byteLength(removed);
    }

    if (options.mirrorPrefix !== undefined) {
      process.stderr.write(`${options.mirrorPrefix}${clipped}\n`);
    }

    options.onChunk?.(clipped);
  };

  if (stream) {
    const decoder = new StringDecoder("utf8");

    const flushChunk = (text: string): void => {
      const lines = (partialLine + text).split(/\r\n|\r(?!$)|\n/u);
      partialLine = (lines.pop() ?? "").slice(-maxLineBytes);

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

    return partial ? [...ring, partial] : [...ring];
  };

  return {
    append,
    chunks: currentChunks,
    formatTail: () => currentChunks().join("\n"),
  };
}
