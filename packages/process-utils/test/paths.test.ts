import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  generatedCacheDirectory,
  generatedDirectoryName,
  isPathWithinDirectory,
  resolveContainedPath,
} from "../src/index.js";

it.each(["..cache", "..config", "src"])(
  "accepts the child directory %s without confusing it with parent traversal",
  (name) => {
    const rootPath = join(tmpdir(), "workspace");
    const candidatePath = join(rootPath, name, "file.ts");
    expect(isPathWithinDirectory(rootPath, candidatePath)).toBe(true);
    expect(resolveContainedPath({ rootPath, candidatePath })).toBe(
      candidatePath,
    );
  },
);

it("keeps disposable Mac outputs under a .noindex directory without renaming the root", () => {
  expect(generatedCacheDirectory("install-cache", "darwin")).toBe(
    join("install-cache", "generated.noindex"),
  );
  expect(generatedDirectoryName("ab", "darwin")).toBe("ab.noindex");

  for (const platform of ["linux", "win32"] as const) {
    expect(generatedDirectoryName("ab", platform)).toBe("ab");
    expect(generatedCacheDirectory("install-cache", platform)).toBe(
      "install-cache",
    );
  }
});
