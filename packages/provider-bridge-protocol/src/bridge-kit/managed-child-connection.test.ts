import { PassThrough } from "node:stream";
import { describe, it, expect } from "vitest";
import { createStderrTailCollector } from "./managed-child-connection.js";

describe("stderr tail limits", () => {
  it("keeps a valid suffix of a single oversized diagnostic", () => {
    const tail = createStderrTailCollector(undefined, { maxBytes: 4000 });
    tail.append("🙂".repeat(2000) + "failure");
    const output = tail.formatTail();
    expect(output.endsWith("failure")).toBe(true);
    expect(output).not.toContain("�");
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(4000);
  });
  it("counts separators and partial UTF-8 lines in the budget", () => {
    const stream = new PassThrough();
    const tail = createStderrTailCollector(stream, { maxBytes: 7 });
    stream.write("old\nabc\n");
    expect(tail.formatTail()).toBe("old\nabc");
    stream.write("🙂🙂");
    expect(tail.chunks()).toEqual(["🙂"]);
    stream.end();
  });
  it("limits both line bytes and retained chunk count", () => {
    const tail = createStderrTailCollector(null, {
      maxLineBytes: 4,
      maxChunks: 2,
    });

    tail.append("abcdef");
    tail.append("ok");
    expect(tail.chunks()).toEqual(["cdef", "ok"]);
    tail.append("last");
    expect(tail.chunks()).toEqual(["ok", "last"]);
  });
});
