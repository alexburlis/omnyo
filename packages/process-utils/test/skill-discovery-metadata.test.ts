import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractCopyrightHolders,
  extractFrontmatterAuthors,
  mergeSkillAuthors,
  readLicenseAuthors,
  readSkillInstalledAtMs,
} from "../src/skill-discovery-metadata.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "omnyo-skill-meta-test-"),
  );

  tempDirs.push(dir);

  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("extractFrontmatterAuthors", () => {
  it("extracts nested metadata.author and top-level author variants", () => {
    expect(
      extractFrontmatterAuthors({
        metadata: {
          author: "illyism",
          source: "https://il.ly/skills/seo-roast",
        },
      }),
    ).toEqual(["illyism"]);

    expect(
      extractFrontmatterAuthors({
        author: "@jeffrey",
        authors: [{ name: "Alireza Rezvani" }, "Jeffrey"],
      }),
    ).toEqual(["jeffrey", "Alireza Rezvani"]);
  });

  it("extracts GitHub repo owner without matching reserved paths or non-GitHub hosts", () => {
    expect(
      extractFrontmatterAuthors({
        source: "https://github.com/Illyism/seo-skills",
        homepage: "https://il.ly/skills/seo-roast",
      }),
    ).toEqual(["Illyism"]);

    expect(
      extractFrontmatterAuthors({
        source: "https://github.com/marketplace/actions",
      }),
    ).toEqual([]);
  });
});

describe("extractCopyrightHolders", () => {
  it("extracts real copyright holders from MIT and BSD license notices", () => {
    expect(
      extractCopyrightHolders(
        "MIT License\n\nCopyright (c) 2026 Ilias Ism\n\nPermission is hereby granted",
      ),
    ).toEqual(["Ilias Ism"]);

    expect(
      extractCopyrightHolders("Copyright 2025 Cursor. All rights reserved.\n"),
    ).toEqual(["Cursor"]);

    expect(
      extractCopyrightHolders(
        "Copyright (c) 2026 Jane Doe <jane@example.com> (https://jane.example)\n",
      ),
    ).toEqual(["Jane Doe"]);
  });

  it("reads year ranges and retains symbol notices before plain year notices", () => {
    expect(
      extractCopyrightHolders(
        "Copyright 2024–2026 Second Author\n" +
          "Copyright © 2019, 2021\tFirst Author <first@example.com> (https://first.example) All rights reserved.\n",
      ),
    ).toEqual(["First Author", "Second Author"]);
  });

  it("rejects blank copyright headers and license boilerplate or placeholders", () => {
    expect(
      extractCopyrightHolders(
        "MIT License\n\nCopyright (c)\n\nPermission is hereby granted, free of charge, to any person obtaining a copy",
      ),
    ).toEqual([]);

    expect(
      extractCopyrightHolders("Copyright 2024 owner or entity authorized by\n"),
    ).toEqual([]);

    expect(
      extractCopyrightHolders("Copyright [yyyy] [name of copyright owner]\n"),
    ).toEqual([]);
  });
});

describe("readLicenseAuthors", () => {
  it("reads sibling LICENSE.md, observes its path, and returns stamp", async () => {
    const dir = await makeTempDir();
    const licensePath = path.join(dir, "LICENSE.md");
    await fs.writeFile(
      licensePath,
      "MIT License\n\nCopyright (c) 2026 Ilias Ism\n",
    );
    const observed: string[] = [];

    const result = await readLicenseAuthors(dir, async (target) => {
      observed.push(target);
    });

    expect(observed).toEqual([licensePath]);
    expect(result.authors).toEqual(["Ilias Ism"]);
    expect(result.licenseStamp).toMatch(/^LICENSE\.md:\d+:/u);
  });

  it("returns empty authors when no license file exists", async () => {
    const dir = await makeTempDir();
    const observe = vi.fn(async () => undefined);

    const result = await readLicenseAuthors(dir, observe);

    expect(observe).not.toHaveBeenCalled();
    expect(result).toEqual({ authors: [], licenseStamp: "none" });
  });
});

describe("mergeSkillAuthors", () => {
  it("deduplicates case-insensitively while preserving order", () => {
    expect(
      mergeSkillAuthors(["illyism", "Ilias Ism"], ["Illyism", "Vercel"]),
    ).toEqual(["illyism", "Ilias Ism", "Vercel"]);
  });
});

describe("readSkillInstalledAtMs", () => {
  it("prefers directory birthtimeMs over modified file mtimeMs and falls back when 0", () => {
    expect(
      readSkillInstalledAtMs(
        { birthtimeMs: 1_700_000_000_000.4, mtimeMs: 1_700_000_100_000 },
        { birthtimeMs: 1_700_000_005_000, mtimeMs: 1_700_000_900_000 },
      ),
    ).toBe(1_700_000_000_000);

    expect(
      readSkillInstalledAtMs(
        { birthtimeMs: 0, mtimeMs: 1_700_000_100_000 },
        { birthtimeMs: 0, mtimeMs: 1_700_000_200_000 },
      ),
    ).toBe(1_700_000_200_000);
  });
});
