import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  publicationReceiptPath,
  runtimePublicationTreeDigest,
} from "../../process-utils/src/publication-retention.mjs";
import {
  formatAppUpdateVersionsDir,
  mutateAppUpdateState,
} from "@omnyo/config/app-update";
import {
  formatNpmRevisionPackageRoot,
  NPM_REVISION_REQUIRED_FILES,
  processArgsReferenceDir,
  pruneNpmRevisions,
  PUBLIC_RELEASE_MARKER_FILE_NAME,
} from "../src/app-update/npm-revision.js";

const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function scratchDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-app-update-storage-"));
  scratchDirs.push(dir);

  return dir;
}

function writePackage(
  packageRoot: string,
  version: string,
  files: readonly string[] = NPM_REVISION_REQUIRED_FILES,
): void {
  for (const file of files) {
    mkdirSync(dirname(join(packageRoot, file)), { recursive: true });
    writeFileSync(join(packageRoot, file), "");
  }

  writeFileSync(join(packageRoot, "package.json"), JSON.stringify({ version }));
}

describe("pruneNpmRevisions", () => {
  it("keeps unknown legacy revisions and staging entries without producer ownership", async () => {
    const dataDir = scratchDir();

    for (const version of ["1.0.0", "1.1.0", "1.2.0"]) {
      writePackage(formatNpmRevisionPackageRoot(dataDir, version), version);
    }

    mkdirSync(join(formatAppUpdateVersionsDir(dataDir), ".staging-1.3.0-1"));

    await pruneNpmRevisions({
      bootstrapEntryPath: join(dataDir, "bundled", "dist", "omnyo-app.js"),
      dataDir,
      keepPackageRoots: [
        formatNpmRevisionPackageRoot(dataDir, "1.1.0"),
        formatNpmRevisionPackageRoot(dataDir, "1.2.0"),
      ],
    });

    expect(readdirSync(formatAppUpdateVersionsDir(dataDir)).sort()).toEqual([
      ".staging-1.3.0-1",
      "1.0.0",
      "1.1.0",
      "1.2.0",
    ]);
  });

  it("leaves a runtime being offered or newer than the kept versions in place", async () => {
    const dataDir = scratchDir();

    for (const version of [
      "1.0.0+private.1",
      "1.1.0+private.1",
      "1.2.0+private.1",
      "1.3.0+private.1",
    ]) {
      writePackage(formatNpmRevisionPackageRoot(dataDir, version), version);
    }

    mkdirSync(
      join(formatAppUpdateVersionsDir(dataDir), ".offer-1.4.0+private.1-abc"),
    );

    await pruneNpmRevisions({
      bootstrapEntryPath: join(dataDir, "bundled", "dist", "omnyo-app.js"),
      dataDir,
      keepPackageRoots: [
        formatNpmRevisionPackageRoot(dataDir, "1.1.0+private.1"),
        formatNpmRevisionPackageRoot(dataDir, "1.2.0+private.1"),
      ],
    });

    expect(readdirSync(formatAppUpdateVersionsDir(dataDir)).sort()).toEqual([
      ".offer-1.4.0+private.1-abc",
      "1.0.0+private.1",
      "1.1.0+private.1",
      "1.2.0+private.1",
      "1.3.0+private.1",
    ]);
  });

  it("keeps the revision that holds the shim's bootstrap entry", async () => {
    const dataDir = scratchDir();

    for (const version of [
      "1.0.0+private.1",
      "1.1.0+private.1",
      "1.2.0+private.1",
    ]) {
      writePackage(formatNpmRevisionPackageRoot(dataDir, version), version);
    }

    await pruneNpmRevisions({
      bootstrapEntryPath: join(
        formatNpmRevisionPackageRoot(dataDir, "1.0.0+private.1"),
        "dist",
        "omnyo-app.js",
      ),
      dataDir,
      keepPackageRoots: [
        formatNpmRevisionPackageRoot(dataDir, "1.2.0+private.1"),
      ],
    });

    expect(readdirSync(formatAppUpdateVersionsDir(dataDir)).sort()).toEqual([
      "1.0.0+private.1",
      "1.1.0+private.1",
      "1.2.0+private.1",
    ]);
  });
  it("retires an owned superseded future candidate only after its publisher and exact contents close", async () => {
    const dataDir = scratchDir();
    const version = "1.3.0";
    const installDir = join(formatAppUpdateVersionsDir(dataDir), version);
    const packageRoot = formatNpmRevisionPackageRoot(dataDir, version);
    writePackage(packageRoot, version);
    writeFileSync(
      join(packageRoot, "dist", "runtime-identity.json"),
      JSON.stringify({ runtimeSha256: "a".repeat(64) }),
    );
    const receiptPath = join(dataDir, "publisher-receipt.json");

    const receipt = {
      id: "job",
      status: "complete",
      sourceCommit: "b".repeat(40),
    };

    const marker = {
      schema: 1,
      owner: "omnyo-runtime-publication",
      jobId: "job",
      sourceCommit: receipt.sourceCommit,
      version,
      runtimeSha256: "a".repeat(64),
      receiptPath,
      treeSha256: await runtimePublicationTreeDigest(installDir),
      activated: false,
    };

    writeFileSync(
      join(installDir, ".publication.json"),
      JSON.stringify(marker),
    );
    mkdirSync(join(dataDir, "private-server-update"));
    writeFileSync(
      join(dataDir, "private-server-update", "approved.json"),
      JSON.stringify({
        schema: 2,
        activation: "idle-only",
        version: "1.4.0",
        protocolVersion: 1,
        sourceCommit: "c".repeat(40),
        runtimeSha256: "d".repeat(64),
        stagedAt: new Date().toISOString(),
      }),
    );

    const args = {
      bootstrapEntryPath: join(dataDir, "bundled", "dist", "omnyo-app.js"),
      dataDir,
      keepPackageRoots: [formatNpmRevisionPackageRoot(dataDir, "1.2.0")],
    };

    expect(await pruneNpmRevisions(args)).toEqual({
      removed: [],
      held: [{ entry: version, reason: "publisher receipt is unavailable" }],
    });
    writeFileSync(
      receiptPath,
      JSON.stringify({ ...receipt, status: "ambiguous" }),
    );
    expect((await pruneNpmRevisions(args)).removed).toEqual([]);
    writeFileSync(receiptPath, JSON.stringify(receipt));

    const durablePath = publicationReceiptPath(
      realpathSync(formatAppUpdateVersionsDir(dataDir)),
      { ...receipt, version },
    );

    writeFileSync(
      durablePath,
      JSON.stringify({
        ...receipt,
        schema: 1,
        kind: "omnyo-publisher-receipt",
        version,
        status: "running",
        owner: { pid: process.pid },
      }),
    );
    expect((await pruneNpmRevisions(args)).removed).toEqual([]);
    rmSync(durablePath);

    writeFileSync(join(installDir, "user-data.txt"), "unique");
    await expect(pruneNpmRevisions(args)).rejects.toThrow(
      "unique or unknown data",
    );
    expect(existsSync(join(installDir, "user-data.txt"))).toBe(true);
    rmSync(join(installDir, "user-data.txt"));
    expect((await pruneNpmRevisions(args)).removed).toEqual([version]);
    expect(existsSync(installDir)).toBe(false);
  });

  it("matches runtimePublicationTreeDigest even when sibling dirs share a hyphen prefix like pino and pino-pretty", async () => {
    const dataDir = scratchDir();
    const version = "1.5.0";
    const installDir = join(formatAppUpdateVersionsDir(dataDir), version);
    const packageRoot = formatNpmRevisionPackageRoot(dataDir, version);

    writePackage(packageRoot, version, [
      ...NPM_REVISION_REQUIRED_FILES,
      "node_modules/pino/package.json",
      "node_modules/pino-pretty/package.json",
    ]);
    writeFileSync(
      join(packageRoot, "dist", "runtime-identity.json"),
      JSON.stringify({ runtimeSha256: "a".repeat(64) }),
    );
    const receiptPath = join(dataDir, "publisher-receipt.json");

    const receipt = {
      id: "job-pino",
      status: "complete",
      sourceCommit: "b".repeat(40),
    };

    writeFileSync(receiptPath, JSON.stringify(receipt));

    const marker = {
      schema: 1,
      owner: "omnyo-runtime-publication",
      jobId: "job-pino",
      sourceCommit: receipt.sourceCommit,
      version,
      runtimeSha256: "a".repeat(64),
      receiptPath,
      treeSha256: await runtimePublicationTreeDigest(installDir),
      activated: false,
    };

    writeFileSync(
      join(installDir, ".publication.json"),
      JSON.stringify(marker),
    );
    mkdirSync(join(dataDir, "private-server-update"));
    writeFileSync(
      join(dataDir, "private-server-update", "approved.json"),
      JSON.stringify({
        schema: 2,
        activation: "idle-only",
        version: "1.6.0",
        protocolVersion: 1,
        sourceCommit: "c".repeat(40),
        runtimeSha256: "d".repeat(64),
        stagedAt: new Date().toISOString(),
      }),
    );

    const outcome = await pruneNpmRevisions({
      bootstrapEntryPath: join(dataDir, "bundled", "dist", "omnyo-app.js"),
      dataDir,
      keepPackageRoots: [formatNpmRevisionPackageRoot(dataDir, "1.6.0")],
    });

    expect(outcome.removed).toEqual([version]);
    expect(existsSync(installDir)).toBe(false);
  });

  it("prunes superseded public releases while keeping current, rollback, bootstrap, newer, and legacy entries", async () => {
    const dataDir = scratchDir();

    const installPublic = (version: string) => {
      const packageRoot = formatNpmRevisionPackageRoot(dataDir, version);
      writePackage(packageRoot, version);
      writeFileSync(
        join(
          formatAppUpdateVersionsDir(dataDir),
          version,
          PUBLIC_RELEASE_MARKER_FILE_NAME,
        ),
        JSON.stringify({
          schema: 1,
          channel: "public-beta",
          version,
          sha512: "c2hhNTEy",
          stagedAt: "2026-12-19T12:00:00.000Z",
        }),
      );

      return packageRoot;
    };

    const bootstrapRoot = installPublic("1.0.358");
    installPublic("1.0.366");
    installPublic("1.0.370");
    const rollbackRoot = installPublic("1.0.373");
    const currentRoot = installPublic("1.0.374");
    installPublic("1.0.375");
    writePackage(formatNpmRevisionPackageRoot(dataDir, "1.0.360"), "1.0.360");

    await mutateAppUpdateState(dataDir, (state) => ({
      ...state,
      current: {
        kind: "npm",
        nodeAbi: process.versions.modules,
        version: "1.0.374",
        packageRoot: currentRoot,
      },
      lastResult: {
        acknowledged: true,
        errorCode: null,
        finishedAt: "2026-12-19T15:16:26.694Z",
        from: { kind: "npm", version: "1.0.373", packageRoot: rollbackRoot },
        id: "pub-1",
        logTail: [],
        message: null,
        outcome: "updated",
        phase: null,
        to: { kind: "npm", version: "1.0.374", packageRoot: currentRoot },
      },
    }));

    const outcome = await pruneNpmRevisions({
      bootstrapEntryPath: join(bootstrapRoot, "dist", "omnyo-app.js"),
      dataDir,
      hasActiveProcessInDir: async () => false,
      keepPackageRoots: [currentRoot],
    });

    expect(outcome.removed).toEqual(["1.0.366", "1.0.370"]);
    expect(outcome.held).toEqual(
      expect.arrayContaining([
        {
          entry: "1.0.358",
          reason:
            "current, rollback, bootstrap, approved offer or recovery binding",
        },
        {
          entry: "1.0.360",
          reason: "legacy runtime has no producer ownership",
        },
        {
          entry: "1.0.375",
          reason: "public runtime is not superseded by an active version",
        },
      ]),
    );
    expect(readdirSync(formatAppUpdateVersionsDir(dataDir)).sort()).toEqual([
      "1.0.358",
      "1.0.360",
      "1.0.373",
      "1.0.374",
      "1.0.375",
    ]);

    const journal = JSON.parse(
      readFileSync(join(dataDir, "app-version-retention.json"), "utf8"),
    ) as { kind: string; status: string; entry: string };

    expect(journal).toMatchObject({
      kind: "public-release",
      status: "complete",
      entry: "1.0.370",
    });
  });

  it("holds superseded public releases when active process checks report live or unknown", async () => {
    const dataDir = scratchDir();

    const installPublic = (version: string) => {
      const packageRoot = formatNpmRevisionPackageRoot(dataDir, version);
      writePackage(packageRoot, version);
      writeFileSync(
        join(
          formatAppUpdateVersionsDir(dataDir),
          version,
          PUBLIC_RELEASE_MARKER_FILE_NAME,
        ),
        JSON.stringify({
          schema: 1,
          channel: "public-beta",
          version,
          sha512: "c2hhNTEy",
          stagedAt: "2026-12-19T12:00:00.000Z",
        }),
      );

      return packageRoot;
    };

    installPublic("1.0.366");

    const liveDir = realpathSync(
      join(formatAppUpdateVersionsDir(dataDir), "1.0.366"),
    );

    installPublic("1.0.367");
    const currentRoot = installPublic("1.0.374");

    const outcome = await pruneNpmRevisions({
      bootstrapEntryPath: join(dataDir, "bundled", "dist", "omnyo-app.js"),
      dataDir,
      hasActiveProcessInDir: async (dir) =>
        dir === liveDir ? true : "unknown",
      keepPackageRoots: [currentRoot],
    });

    expect(outcome.removed).toEqual([]);
    expect(outcome.held).toEqual(
      expect.arrayContaining([
        {
          entry: "1.0.366",
          reason: "superseded public runtime still has live processes",
        },
        {
          entry: "1.0.367",
          reason: "active process check unavailable",
        },
      ]),
    );
    expect(existsSync(liveDir)).toBe(true);
    expect(
      existsSync(join(formatAppUpdateVersionsDir(dataDir), "1.0.367")),
    ).toBe(true);
  });

  it("matches process args with exact directory boundaries", () => {
    const target = "/Users/alex/.omnyo/app-versions/1.0.37";
    expect(
      processArgsReferenceDir(
        "node /Users/alex/.omnyo/app-versions/1.0.374/node_modules/omnyo-app/dist/omnyo-app.js",
        target,
      ),
    ).toBe(false);
    expect(
      processArgsReferenceDir(
        "node /Users/alex/.omnyo/app-versions/1.0.37/node_modules/omnyo-app/dist/omnyo-app.js",
        target,
      ),
    ).toBe(true);
    expect(
      processArgsReferenceDir(
        'node "/Users/alex/.omnyo/app-versions/1.0.37"',
        target,
      ),
    ).toBe(true);
  });
});
