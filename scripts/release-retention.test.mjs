import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  DEFAULT_KEEP_RELEASE_VERSIONS,
  compareSemverDesc,
  extractReleaseVersionFromEntryName,
  isProtectedReleaseStagingParent,
  pruneReleaseStagingDir,
} from "./lib/release-retention.mjs";

const tempRoots = [];

after(async () => {
  await Promise.all(
    tempRoots.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);

  return dir;
}

describe("release-retention", () => {
  it("extracts semver versions from supported staging directory names", () => {
    assert.equal(DEFAULT_KEEP_RELEASE_VERSIONS, 2);
    assert.equal(
      extractReleaseVersionFromEntryName("1.0.403-31d398cbc5-public"),
      "1.0.403",
    );
    assert.equal(
      extractReleaseVersionFromEntryName("1.0.402-ca93ab1f4b-companions"),
      "1.0.402",
    );
    assert.equal(
      extractReleaseVersionFromEntryName("hosted-1.0.395-a0d408a957"),
      "1.0.395",
    );
    assert.equal(
      extractReleaseVersionFromEntryName("hosted-demo-1.0.389-7cff5806c9"),
      "1.0.389",
    );
    assert.equal(
      extractReleaseVersionFromEntryName("public-hot-1.0.389-7cff5806c9"),
      "1.0.389",
    );
    assert.equal(
      extractReleaseVersionFromEntryName("batch-1.0.394"),
      "1.0.394",
    );
    assert.equal(extractReleaseVersionFromEntryName("1.0.402"), "1.0.402");
    assert.equal(extractReleaseVersionFromEntryName("publisher"), null);
    assert.equal(extractReleaseVersionFromEntryName("ios-build-cache"), null);
    assert.equal(
      extractReleaseVersionFromEntryName("release-candidates"),
      null,
    );
    assert.equal(extractReleaseVersionFromEntryName("preview-abc.json"), null);
    assert.equal(extractReleaseVersionFromEntryName(".DS_Store"), null);
  });

  it("orders semver versions numerically descending", () => {
    const sorted = ["1.0.9", "1.0.10", "1.0.999", "1.1.0", "2.0.0"].sort(
      compareSemverDesc,
    );

    assert.deepEqual(sorted, ["2.0.0", "1.1.0", "1.0.999", "1.0.10", "1.0.9"]);
  });

  it("recognizes only omnyo-private-releases staging parents", () => {
    assert.equal(
      isProtectedReleaseStagingParent("/tmp/omnyo-private-releases/public-mac"),
      true,
    );
    assert.equal(
      isProtectedReleaseStagingParent(
        "/tmp/omnyo-private-releases/private-ship",
      ),
      true,
    );
    assert.equal(
      isProtectedReleaseStagingParent(
        "/tmp/omnyo-private-releases/daily-native",
      ),
      true,
    );
    assert.equal(
      isProtectedReleaseStagingParent(
        "/tmp/omnyo-private-releases/ios-build-cache",
      ),
      false,
    );
    assert.equal(isProtectedReleaseStagingParent("/tmp/public-mac"), false);
  });

  it("keeps strictly the newest 2 distinct versions across mixed naming styles and preserves non-versioned entries", async () => {
    const root = await makeTempDir("omnyo-retention-");
    const publicMac = join(root, "omnyo-private-releases", "public-mac");
    await mkdir(publicMac, { recursive: true });

    const dirs = [
      "1.0.403-abc-public",
      "1.0.402-def-public",
      "1.0.402-def-companions",
      "1.0.401-ghi-public",
      "hosted-1.0.395-xyz",
      "hosted-demo-1.0.389-abc",
      "public-hot-1.0.389-abc",
      "batch-1.0.394",
      "publisher",
      "ios-build-cache",
    ];

    for (const dir of dirs) {
      await mkdir(join(publicMac, dir), { recursive: true });
      await writeFile(join(publicMac, dir, "artifact.bin"), "payload-data");
    }

    await writeFile(join(publicMac, "preview-abc.json"), "{}");
    await writeFile(join(publicMac, ".DS_Store"), "");

    const result = await pruneReleaseStagingDir(publicMac);

    assert.equal(result.skipped, false);
    assert.deepEqual(result.keptVersions, ["1.0.403", "1.0.402"]);
    assert.deepEqual(result.removedEntries, [
      "1.0.401-ghi-public",
      "batch-1.0.394",
      "hosted-1.0.395-xyz",
      "hosted-demo-1.0.389-abc",
      "public-hot-1.0.389-abc",
    ]);
    assert.equal(result.reclaimedBytes, 5 * "payload-data".length);

    const remaining = (await readdir(publicMac)).sort();
    assert.deepEqual(remaining, [
      ".DS_Store",
      "1.0.402-def-companions",
      "1.0.402-def-public",
      "1.0.403-abc-public",
      "ios-build-cache",
      "preview-abc.json",
      "publisher",
    ]);
  });

  it("handles bare version dirs in private-ship and numeric semver ordering", async () => {
    const root = await makeTempDir("omnyo-retention-ship-");
    const privateShip = join(root, "omnyo-private-releases", "private-ship");
    await mkdir(privateShip, { recursive: true });

    for (const dir of ["1.0.9", "1.0.10", "1.0.2", "1.1.0", "1.0.999"]) {
      await mkdir(join(privateShip, dir), { recursive: true });
    }

    const result = await pruneReleaseStagingDir(privateShip);

    assert.equal(result.skipped, false);
    assert.deepEqual(result.keptVersions, ["1.1.0", "1.0.999"]);
    assert.deepEqual(result.removedEntries, ["1.0.10", "1.0.2", "1.0.9"]);
    assert.deepEqual((await readdir(privateShip)).sort(), ["1.0.999", "1.1.0"]);
  });

  it("honors protectPaths even for older versions", async () => {
    const root = await makeTempDir("omnyo-retention-protect-");
    const publicMac = join(root, "omnyo-private-releases", "public-mac");
    await mkdir(publicMac, { recursive: true });

    for (const dir of [
      "1.0.403-a-public",
      "1.0.402-b-public",
      "1.0.401-c-public",
      "1.0.400-d-public",
    ]) {
      await mkdir(join(publicMac, dir), { recursive: true });
    }

    const protectedDir = join(publicMac, "1.0.400-d-public");

    const result = await pruneReleaseStagingDir(publicMac, {
      protectPaths: [protectedDir],
    });

    assert.deepEqual(result.keptVersions, ["1.0.403", "1.0.402"]);
    assert.deepEqual(result.removedEntries, ["1.0.401-c-public"]);
    assert.deepEqual((await readdir(publicMac)).sort(), [
      "1.0.400-d-public",
      "1.0.402-b-public",
      "1.0.403-a-public",
    ]);
  });

  it("skips directories outside omnyo-private-releases unless allowAnyParent is true", async () => {
    const arbitrary = await makeTempDir("omnyo-retention-arbitrary-");

    for (const dir of ["1.0.3-a", "1.0.2-b", "1.0.1-c"]) {
      await mkdir(join(arbitrary, dir), { recursive: true });
    }

    const skipped = await pruneReleaseStagingDir(arbitrary);
    assert.equal(skipped.skipped, true);
    assert.deepEqual((await readdir(arbitrary)).sort(), [
      "1.0.1-c",
      "1.0.2-b",
      "1.0.3-a",
    ]);

    const allowed = await pruneReleaseStagingDir(arbitrary, {
      allowAnyParent: true,
    });

    assert.equal(allowed.skipped, false);
    assert.deepEqual(allowed.removedEntries, ["1.0.1-c"]);
  });

  it("skips missing directories cleanly and rejects invalid keepVersions", async () => {
    const root = await makeTempDir("omnyo-retention-missing-");
    const missing = join(root, "omnyo-private-releases", "public-mac");
    const result = await pruneReleaseStagingDir(missing);
    assert.equal(result.skipped, true);
    await assert.rejects(
      () => pruneReleaseStagingDir(missing, { keepVersions: 0 }),
      RangeError,
    );
  });
});
