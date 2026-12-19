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

it("reuses a bounded buffer across UTF-8 chunks and calls", () => {
  const encode = vi.spyOn(TextEncoder.prototype, "encodeInto");

  try {
    const length = serializedByteLength("é".repeat(32768));
    const next = serializedByteLength("cache");
    const buffers = encode.mock.calls.map(([, buffer]) => buffer);
    expect(length).toBe(65536);
    expect(next).toBe(5);
    expect(buffers.length).toBeGreaterThan(2);
    expect(new Set(buffers).size).toBe(1);
  } finally {
    encode.mockRestore();
  }
});
