import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  compactToolOutputForContext,
  DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES,
} from "./tool-output-compaction.js";

describe("compactToolOutputForContext", () => {
  it("passes through output at or below the byte threshold unchanged", () => {
    const exact = "a".repeat(DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES);
    const result = compactToolOutputForContext(exact);

    expect(result.status).toBe("passthrough");
    expect(result.text).toBe(exact);
    expect(result.originalBytes).toBe(
      DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES,
    );
    expect(result.originalLines).toBe(1);
    expect(result.contentDigest).toBe(
      createHash("sha256").update(exact, "utf8").digest("hex"),
    );
  });

  it("compacts large multi-line output with head, tail, omitted counts, digest, and file reference", () => {
    const lines = Array.from(
      { length: 400 },
      (_, i) => `line-${String(i + 1).padStart(3, "0")}: ${"x".repeat(60)}`,
    );

    const output = lines.join("\n");

    const result = compactToolOutputForContext(output, {
      thresholdBytes: 4 * 1024,
      headLines: 5,
      tailLines: 4,
      maxCompactedBytes: 2 * 1024,
      toolName: "shell",
      reference: { kind: "file", path: "/tmp/omnyo/tool-out-123.log" },
    });

    expect(result.status).toBe("compacted");

    if (result.status !== "compacted") {
      throw new Error("expected compacted result");
    }

    expect(result.originalBytes).toBe(Buffer.byteLength(output, "utf8"));
    expect(result.compactedBytes).toBeLessThan(result.originalBytes);
    expect(result.originalLines).toBe(400);
    expect(result.headLines).toBe(5);
    expect(result.tailLines).toBe(4);
    expect(result.omittedLines).toBe(391);
    expect(result.omittedBytes).toBeGreaterThan(0);
    expect(result.reference).toEqual({
      kind: "file",
      path: "/tmp/omnyo/tool-out-123.log",
    });

    expect(result.text).toContain("[tool output compacted: shell]");
    expect(result.text).toContain(
      "Full output preserved at: /tmp/omnyo/tool-out-123.log",
    );
    expect(result.text).toContain(`sha256=${result.contentDigest}`);
    expect(result.text).toContain("line-001:");
    expect(result.text).toContain("line-005:");
    expect(result.text).toContain("line-397:");
    expect(result.text).toContain("line-400:");
    expect(result.text).not.toContain("line-200:");
    expect(result.text).toContain("[391 lines /");
  });

  it("supports handle references and reports explicit none reference when omitted", () => {
    const big = Array.from(
      { length: 200 },
      (_, i) => `row ${i} ${"y".repeat(90)}`,
    ).join("\n");

    const withHandle = compactToolOutputForContext(big, {
      reference: { kind: "handle", id: "out_abc123" },
    });

    expect(withHandle.status).toBe("compacted");
    expect(withHandle.text).toContain("Full output handle: out_abc123");

    const withoutRef = compactToolOutputForContext(big);
    expect(withoutRef.status).toBe("compacted");
    expect(withoutRef.text).toContain(
      "Full output reference: none provided (caller owns retention)",
    );
  });

  it("bounds a single huge UTF-8 line without exceeding maxCompactedBytes", () => {
    const hugeSingleLine = "é".repeat(20_000);

    const result = compactToolOutputForContext(hugeSingleLine, {
      thresholdBytes: 1024,
      maxLineBytes: 200,
      maxCompactedBytes: 512,
    });

    expect(result.status).toBe("compacted");

    if (result.status !== "compacted") {
      throw new Error("expected compacted result");
    }

    expect(result.headLines).toBe(1);
    expect(result.tailLines).toBe(0);
    expect(result.omittedBytes).toBeGreaterThan(39_000);
    expect(result.compactedBytes).toBeLessThan(1024);
    expect(result.text).toContain("…");
  });

  it("strips trailing empty line from newline-terminated output and sanitizes single-line headers", () => {
    const output = `${Array.from({ length: 120 }, (_, i) => `entry-${i + 1}`).join("\n")}\n`;

    const result = compactToolOutputForContext(output, {
      thresholdBytes: 100,
      headLines: 2,
      tailLines: 2,
      toolName: "bash\ninjected",
      reference: { kind: "handle", id: "out_1\nextra" },
    });

    expect(result.status).toBe("compacted");

    if (result.status !== "compacted") {
      throw new Error("expected compacted result");
    }

    expect(result.originalLines).toBe(120);
    expect(result.text).toContain("[tool output compacted: bash injected]");
    expect(result.text).toContain("Full output handle: out_1 extra");
    expect(result.text).toContain("entry-119\nentry-120");
  });

  it("skips lines truncated to empty under tiny budgets", () => {
    const output = "abcdef\nghijkl\nmnopqr\n";

    const result = compactToolOutputForContext(output, {
      thresholdBytes: 4,
      headLines: 2,
      tailLines: 2,
      maxLineBytes: 2,
      maxCompactedBytes: 2,
    });

    expect(result.status).toBe("compacted");

    if (result.status !== "compacted") {
      throw new Error("expected compacted result");
    }

    expect(result.headLines).toBe(0);
    expect(result.tailLines).toBe(0);
  });

  it("rejects invalid numeric options", () => {
    expect(() =>
      compactToolOutputForContext("ok", { thresholdBytes: 0 }),
    ).toThrow(RangeError);
    expect(() => compactToolOutputForContext("ok", { headLines: -1 })).toThrow(
      RangeError,
    );
    expect(() =>
      compactToolOutputForContext("ok", { maxLineBytes: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      compactToolOutputForContext("ok", { maxCompactedBytes: -5 }),
    ).toThrow(RangeError);
  });
});
