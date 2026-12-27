import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEMPLATES_DIR = fileURLToPath(
  new URL("../src/templates", import.meta.url),
);

const LARGE_GUIDE_BYTES = 20 * 1024;

const MAX_SECTION_INDEX_BYTES = 1200;

interface IndexEntry {
  start: number;
  end: number;
  label: string;
}

function parseSectionIndex(raw: string): {
  indexBlock: string;
  entries: IndexEntry[];
  indexEndLine: number;
} {
  const lines = raw.split("\n");
  const headerIdx = lines.indexOf("## Section index");
  expect(headerIdx, "missing ## Section index heading").toBeGreaterThan(-1);

  const entries: IndexEntry[] = [];
  let cursor = headerIdx + 1;

  while (cursor < lines.length) {
    const line = lines[cursor] ?? "";

    if (line.startsWith("- L")) {
      const match = /^- L(\d+)-L(\d+): (.+)$/u.exec(line);
      expect(match, `malformed index entry: ${line}`).not.toBeNull();

      entries.push({
        start: Number(match![1]),
        end: Number(match![2]),
        label: match![3]!,
      });
    } else if (entries.length > 0 && line.trim() === "") {
      break;
    }

    cursor += 1;
  }

  return {
    indexBlock: lines.slice(headerIdx, cursor).join("\n"),
    entries,
    indexEndLine: cursor + 1,
  };
}

describe("omnyo-guide section indexes", () => {
  const guideFiles = readdirSync(TEMPLATES_DIR)
    .filter((file) => file.startsWith("omnyo-guide-") && file.endsWith(".md"))
    .sort();

  const largeGuides = guideFiles.filter((file) => {
    const size = Buffer.byteLength(
      readFileSync(path.join(TEMPLATES_DIR, file), "utf8"),
      "utf8",
    );

    return size >= LARGE_GUIDE_BYTES;
  });

  it("covers all guides >= 20 KiB with a compact section index and valid line ranges", () => {
    expect(largeGuides.length).toBeGreaterThanOrEqual(6);

    for (const file of largeGuides) {
      const raw = readFileSync(path.join(TEMPLATES_DIR, file), "utf8");
      const lines = raw.split("\n");
      const totalBytes = Buffer.byteLength(raw, "utf8");
      const { indexBlock, entries, indexEndLine } = parseSectionIndex(raw);
      const indexBytes = Buffer.byteLength(indexBlock, "utf8");

      expect(
        entries.length,
        `${file} should index multiple sections`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        indexBytes,
        `${file} index should stay compact`,
      ).toBeLessThanOrEqual(MAX_SECTION_INDEX_BYTES);
      expect(indexBytes / totalBytes, `${file} index ratio`).toBeLessThan(0.03);

      let prevEnd = indexEndLine - 1;

      for (const entry of entries) {
        expect(entry.start, `${file}: ${entry.label} start`).toBeGreaterThan(
          prevEnd,
        );
        expect(entry.end, `${file}: ${entry.label} end`).toBeGreaterThanOrEqual(
          entry.start,
        );
        expect(
          entry.end,
          `${file}: ${entry.label} in bounds`,
        ).toBeLessThanOrEqual(lines.length);
        prevEnd = entry.end;
      }

      for (let i = indexEndLine - 1; i < lines.length; i += 1) {
        const line = lines[i] ?? "";

        if (/^## /u.test(line)) {
          const lineNumber = i + 1;

          const covered = entries.some(
            (entry) => lineNumber >= entry.start && lineNumber <= entry.end,
          );

          expect(
            covered,
            `${file} heading "${line}" at L${lineNumber} uncovered`,
          ).toBe(true);
        }
      }
    }
  });
});
