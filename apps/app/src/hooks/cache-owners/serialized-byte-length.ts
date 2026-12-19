const encoder = new TextEncoder();

const buffer = new Uint8Array(16 * 1024);

export function serializedByteLength(serialized: string): number {
  let offset = 0;
  let bytes = 0;

  while (offset < serialized.length) {
    const { read, written } = encoder.encodeInto(
      serialized.slice(offset),
      buffer,
    );

    offset += read;
    bytes += written;
  }

  return bytes;
}
