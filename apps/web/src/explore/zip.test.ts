import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { createZipArchive } from "./zip.server";

function parseLocalEntries(archive: Uint8Array) {
  const view = Buffer.from(archive);
  const files: Array<{ path: string; content: Buffer }> = [];
  let cursor = 0;

  while (
    cursor + 4 <= view.length &&
    view.readUInt32LE(cursor) === 0x04034b50
  ) {
    const compressedSize = view.readUInt32LE(cursor + 18);
    const nameLength = view.readUInt16LE(cursor + 26);
    const extraLength = view.readUInt16LE(cursor + 28);
    const nameStart = cursor + 30;
    const dataStart = nameStart + nameLength + extraLength;

    const path = view
      .subarray(nameStart, nameStart + nameLength)
      .toString("utf8");

    const content = inflateRawSync(
      view.subarray(dataStart, dataStart + compressedSize),
    );

    files.push({ path, content });
    cursor = dataStart + compressedSize;
  }

  return files;
}

describe("deterministic ZIP archive builder", () => {
  it("writes a valid PKZIP archive that round-trips exact UTF-8 and binary bytes", () => {
    const entries = [
      { path: "seo-skills/SKILL.md", content: "# SEO Skills — UTF-8 ✓\n" },
      {
        path: "seo-skills/scripts/verify-redirects.sh",
        content: "#!/bin/sh\necho ok\n",
      },
    ];

    const first = createZipArchive(entries);
    const second = createZipArchive(entries);

    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(
      parseLocalEntries(first).map(({ path, content }) => ({
        path,
        content: content.toString("utf8"),
      })),
    ).toEqual(entries);

    const scratch = mkdtempSync(join(tmpdir(), "omnyo-zip-test-"));

    try {
      const zipFile = join(scratch, "archive.zip");
      writeFileSync(zipFile, first);
      execFileSync("unzip", ["-t", zipFile], { stdio: "pipe" });
      execFileSync("unzip", ["-q", zipFile, "-d", scratch], { stdio: "pipe" });
      expect(readFileSync(join(scratch, entries[0].path), "utf8")).toBe(
        entries[0].content,
      );
      expect(readFileSync(join(scratch, entries[1].path), "utf8")).toBe(
        entries[1].content,
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("rejects duplicate, empty, absolute, backslash, or traversal paths", () => {
    for (const badPath of [
      "",
      "/etc/passwd",
      "../escape.md",
      "a/../b.md",
      "a\\b.md",
      "dir/",
      "a//b",
    ]) {
      expect(() =>
        createZipArchive([{ path: badPath, content: "x" }]),
      ).toThrow();
    }

    expect(() =>
      createZipArchive([
        { path: "a/SKILL.md", content: "1" },
        { path: "a/SKILL.md", content: "2" },
      ]),
    ).toThrow(/Duplicate/);
  });
});
