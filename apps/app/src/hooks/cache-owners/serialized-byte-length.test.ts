import { expect, it, vi } from "vitest";
import { serializedByteLength } from "./serialized-byte-length";

it.each([
  "",
  "a".repeat(8192),
  "🫖漢".repeat(9000),
  "a".repeat(16 * 1024 - 10) + "🦊",
  '\\\\\n"',
  "\u007f",
  "\u0080",
  "é🫖漢",
  "\ud800",
  "e\u0301",
])("matches UTF-8 bytes for serialized cache payload %#", (text) => {
  const serialized = JSON.stringify({ text });
  expect(serializedByteLength(serialized)).toBe(
    new TextEncoder().encode(serialized).length,
  );
});

it("counts UTF-8 bytes without allocating buffers or invoking TextEncoder", () => {
  const encode = vi.spyOn(TextEncoder.prototype, "encodeInto");

  try {
    const length = serializedByteLength("é".repeat(32768));
    const next = serializedByteLength("cache");
    expect(length).toBe(65536);
    expect(next).toBe(5);
    expect(encode).not.toHaveBeenCalled();
  } finally {
    encode.mockRestore();
  }
});
