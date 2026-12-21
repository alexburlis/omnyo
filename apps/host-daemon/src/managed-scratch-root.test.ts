import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveManagedScratchRootPath } from "./managed-scratch-root.js";

const INSTALLATION_ID = "11111111-1111-4111-8111-111111111111";

const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const VOLUME_ID = "135c0e5f-21c1-455f-a136-e7a6a7d73654";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
}

async function createFixture(options?: {
  volumeId?: string;
  installationId?: string;
  markerInstallationId?: string;
}) {
  const installationId = options?.installationId ?? INSTALLATION_ID;
  const dataDir = await makeTempDir("omnyo-managed-data-");
  const homeDirectory = await makeTempDir("omnyo-managed-home-");
  const scratchDir = path.join(homeDirectory, "scratch");
  const omnyoDir = path.join(scratchDir, "omnyo");
  const rootPath = path.join(omnyoDir, `${installationId}--managed-cleanup`);
  await fs.mkdir(rootPath, { recursive: true });

  const stateDir = path.join(
    dataDir,
    "plugins",
    "omnyo--storage-retention",
    "host-data",
    "managed-cleanup",
  );

  await fs.mkdir(stateDir, { recursive: true });

  const anchorPaths = [homeDirectory, scratchDir, omnyoDir, rootPath];
  const anchors = [];

  for (const target of anchorPaths) {
    const stats = await fs.lstat(target, { bigint: true });
    anchors.push({
      path: target,
      identity: {
        dev: String(stats.dev),
        ino: String(stats.ino),
        ...(options?.volumeId !== undefined
          ? { volumeId: options.volumeId }
          : {}),
      },
    });
  }

  const installationFile = path.join(stateDir, "installation.json");
  await fs.writeFile(
    installationFile,
    JSON.stringify({ version: 1, id: installationId, anchors }),
  );

  const markerFile = path.join(rootPath, ".managed-cleanup.json");
  await fs.writeFile(
    markerFile,
    JSON.stringify({
      version: 1,
      installationId: options?.markerInstallationId ?? installationId,
    }),
  );

  return {
    dataDir,
    homeDirectory,
    scratchDir,
    omnyoDir,
    rootPath,
    installationFile,
    markerFile,
    anchors,
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("resolveManagedScratchRootPath", () => {
  it("returns null without warning when installation.json is missing", async () => {
    const dataDir = await makeTempDir("omnyo-managed-missing-");
    const homeDirectory = await makeTempDir("omnyo-managed-home-");
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir,
        homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns the verified managed scratch root when anchors and marker match", async () => {
    const fixture = await createFixture();
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBe(fixture.rootPath);
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts a changed dev number when volumeId is recorded", async () => {
    const fixture = await createFixture({ volumeId: VOLUME_ID });

    const anchors = fixture.anchors.map((anchor) => ({
      ...anchor,
      identity: { ...anchor.identity, dev: "999999" },
    }));

    await fs.writeFile(
      fixture.installationFile,
      JSON.stringify({ version: 1, id: INSTALLATION_ID, anchors }),
    );
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBe(fixture.rootPath);
    expect(warn).not.toHaveBeenCalled();
  });

  it("returns null and warns when a device changes without volumeId", async () => {
    const fixture = await createFixture();

    const anchors = fixture.anchors.map((anchor) => ({
      ...anchor,
      identity: { ...anchor.identity, dev: "999999" },
    }));

    await fs.writeFile(
      fixture.installationFile,
      JSON.stringify({ version: 1, id: INSTALLATION_ID, anchors }),
    );
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("returns null and warns when an anchor inode changes", async () => {
    const fixture = await createFixture();
    const backup = `${fixture.rootPath}.bak`;
    await fs.rename(fixture.rootPath, backup);
    await fs.mkdir(fixture.rootPath);
    await fs.copyFile(
      path.join(backup, ".managed-cleanup.json"),
      fixture.markerFile,
    );
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("returns null and warns when the marker installationId does not match", async () => {
    const fixture = await createFixture({ markerInstallationId: OTHER_ID });
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each(["scratch", "omnyo", "root", "marker"] as const)(
    "returns null and warns when %s is a symlink",
    async (target) => {
      const fixture = await createFixture();
      const targetDir = await makeTempDir("omnyo-managed-symlink-");

      if (target === "scratch") {
        await fs.rename(fixture.scratchDir, path.join(targetDir, "scratch"));
        await fs.symlink(path.join(targetDir, "scratch"), fixture.scratchDir);
      } else if (target === "omnyo") {
        await fs.rename(fixture.omnyoDir, path.join(targetDir, "omnyo"));
        await fs.symlink(path.join(targetDir, "omnyo"), fixture.omnyoDir);
      } else if (target === "root") {
        await fs.rename(fixture.rootPath, path.join(targetDir, "root"));
        await fs.symlink(path.join(targetDir, "root"), fixture.rootPath);
      } else {
        await fs.rename(fixture.markerFile, path.join(targetDir, "marker"));
        await fs.symlink(path.join(targetDir, "marker"), fixture.markerFile);
      }

      const warn = vi.fn();

      await expect(
        resolveManagedScratchRootPath({
          dataDir: fixture.dataDir,
          homeDirectory: fixture.homeDirectory,
          logger: { debug: vi.fn(), warn },
        }),
      ).resolves.toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    },
  );

  it("returns null and warns when anchors point to a different home directory", async () => {
    const fixture = await createFixture();
    const otherHome = await makeTempDir("omnyo-managed-other-home-");
    const warn = vi.fn();

    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: otherHome,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("returns null and warns on corrupt installation JSON or non-UUID id", async () => {
    const fixture = await createFixture();
    const warn = vi.fn();

    await fs.writeFile(fixture.installationFile, "{not-json");
    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();

    await fs.writeFile(
      fixture.installationFile,
      JSON.stringify({
        version: 1,
        id: "not-a-uuid",
        anchors: fixture.anchors,
      }),
    );
    await expect(
      resolveManagedScratchRootPath({
        dataDir: fixture.dataDir,
        homeDirectory: fixture.homeDirectory,
        logger: { debug: vi.fn(), warn },
      }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
