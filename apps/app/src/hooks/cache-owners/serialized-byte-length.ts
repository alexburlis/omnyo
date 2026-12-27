export function serializedByteLength(serialized: string): number {
  let bytes = 0;

  for (let i = 0; i < serialized.length; i += 1) {
    const code = serialized.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < serialized.length) {
      const next = serialized.charCodeAt(i + 1);

      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
}
