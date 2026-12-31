import { describe, expect, it, vi, afterEach } from "vitest";
import { isImageStream, pdfReader, type Source } from "./pdf-source";
import { visibleTile } from "./pdf-geometry";

const file: Source = {
  sizeBytes: 500_000_000,
  etag: '"r1"',
  url: "/preview",
  headers: [],
  bytes: new Uint8Array([0, 1, 2]),
};

describe("PDF byte access", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("never fetches a complete sample, reuses small blocks and evicts old ones", () => {
    const range = vi.fn((_: Source, start: number, end: number) =>
      Uint8Array.from({ length: end - start + 1 }, (_, i) => (i + start) % 256),
    );

    const read = pdfReader(file, range);
    read(0, new Uint8Array(3));
    expect(range).not.toHaveBeenCalled();
    const dest = new Uint8Array(4);
    read(1, dest);
    expect([...dest]).toEqual([1, 2, 3, 4]);
    read(4094, dest);
    expect([...dest]).toEqual([254, 255, 0, 1]);
    read(4095, dest);
    expect(range).toHaveBeenCalledTimes(2);

    for (let i = 2; i <= 1024; i++) read(i * 4096, dest);
    read(3, dest);
    expect(range).toHaveBeenCalledTimes(1026);
    expect(() => read(file.sizeBytes - 1, dest)).toThrow(/offset/);
  });
  it("reuses a multi-block index across document reopens", () => {
    const range = vi.fn((_: Source, start: number, end: number) =>
      Uint8Array.from({ length: end - start + 1 }, (_, i) => (start + i) % 251),
    );

    const read = pdfReader(file, range);
    const start = file.sizeBytes - 12250;
    const index = new Uint8Array(12080);
    read(start, index);
    const requests = range.mock.calls.length;
    expect(requests).toBeGreaterThan(0);
    const next = new Uint8Array(index.length);
    read(start, next);
    expect(range).toHaveBeenCalledTimes(requests);
    expect(next).toEqual(index);
    expect(next.at(-1)).toBe((start + index.length - 1) % 251);
  });

  it("releases each bulk buffer after copying and keeps the sample intact", () => {
    const parts: ArrayBuffer[] = [];

    const range = (_: Source, start: number, end: number) => {
      const part = new Uint8Array(end - start + 1).fill(parts.length + 3);
      parts.push(part.buffer);

      return part;
    };

    const read = pdfReader(file, range);
    const dest = new Uint8Array(3 + 512 * 1024 + 64000);
    read(0, dest);
    expect([...dest.slice(0, 4)]).toEqual([0, 1, 2, 3]);
    expect(dest.at(-1)).toBe(4);
    expect(parts.map((part) => part.byteLength)).toEqual([0, 0]);
    expect([...file.bytes]).toEqual([0, 1, 2]);
  });

  it("splits large PDFium reads and clips the final block to EOF", () => {
    const range = vi.fn(
      (_: Source, start: number, end: number) =>
        new Uint8Array(end - start + 1),
    );

    const read = pdfReader(file, range);
    read(file.sizeBytes - 2 ** 21, new Uint8Array(2 ** 21));
    expect(range).toHaveBeenCalledTimes(4);
    read(file.sizeBytes - 1, new Uint8Array(1));
    expect(range.mock.calls.at(-1)?.[2]).toBe(file.sizeBytes - 1);

    for (const [, start, end] of range.mock.calls)
      expect(end - start + 1).toBeLessThanOrEqual(512 * 1024);
  });
  it.each([
    [200, '"r1"', "bytes 0-4095/500000000", "application/pdf", 4096],
    [206, '"r2"', "bytes 0-4095/500000000", "application/pdf", 4096],
    [206, '"r1"', "bytes 1-4096/500000000", "application/pdf", 4096],
    [206, '"r1"', "bytes 0-4095/500000000", "text/html", 4096],
    [206, '"r1"', "bytes 0-4095/500000000", "application/pdf", 4095],
  ])(
    "rejects a stale, ignored or malformed range before materializing the body (%s %s %s %s %s)",
    (status, etag, contentRange, mime, size) => {
      const headers = new Headers({
        etag: etag,
        "content-range": contentRange,
        "content-type": mime,
      });

      vi.stubGlobal(
        "XMLHttpRequest",
        class {
          status = status;
          response = new Blob([new Uint8Array(size)]);
          open = vi.fn();
          setRequestHeader = vi.fn();
          send = vi.fn();
          getResponseHeader = (name: string) => headers.get(name);
        },
      );
      expect(() => pdfReader(file)(4, new Uint8Array(2))).toThrow(/Refresh/);
    },
  );
  it("only elides exact image samples during text extraction", () => {
    const header =
      "7 0 obj\n<< /Type /XObject /Subtype /Image /Width 200 /Height 200 /Length 120000 >>\nstream\n";

    const check = (s: string) =>
      isImageStream(new TextEncoder().encode(s), 120000);

    expect(check(header)).toBe(true);

    for (const bad of [
      "Form",
      "Image /Subtype /Form",
      "Image /Info (text)",
      "Image /Mask << /X 2 >>",
      "Image /Other 7 0 R",
    ])
      expect(check(header.replace("Image", bad))).toBe(false);
    expect(check(header.replace("120000", "120001"))).toBe(false);
    expect(check(header + "data")).toBe(false);
    expect(check(header.replace("7 0 obj", ""))).toBe(false);
  });
  it("caps high-DPI canvas allocations at high zoom", () => {
    vi.stubGlobal("window", { devicePixelRatio: 3 });

    const el = {
      clientWidth: 3840,
      clientHeight: 2160,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    } as HTMLElement;

    const t = visibleTile(
      { page: 1, rotation: 0, width: 4096, height: 4096, glyphs: [] },
      32768,
      32768,
      el,
      el,
    );

    expect(t.w * t.h).toBeLessThanOrEqual(2400000);
  });
});
