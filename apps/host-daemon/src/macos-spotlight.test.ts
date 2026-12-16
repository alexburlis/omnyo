import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyMacosSpotlightExclusions,
  discoverMacosSpotlightCandidates,
  inspectMacosSpotlight,
  isPathExcludedByList,
  parseMdutilStatusOutput,
  restoreMacosSpotlightBackup,
} from "./macos-spotlight.js";

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();

    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("parseMdutilStatusOutput", () => {
  it("detects enabled, disabled, and unknown outputs", () => {
    expect(parseMdutilStatusOutput("/:\n\tIndexing enabled.\n")).toBe(
      "enabled",
    );
    expect(
      parseMdutilStatusOutput("/:\n\tIndexing and searching disabled.\n"),
    ).toBe("disabled");
    expect(parseMdutilStatusOutput("/:\n\tIndexing disabled.\n")).toBe(
      "disabled",
    );
    expect(parseMdutilStatusOutput("")).toBe("unknown");
  });
});

describe("isPathExcludedByList", () => {
  it("matches exact paths and child paths under excluded parents", () => {
    const exclusions = ["/Users/alex/projects", "/Users/alex/.omnyo/"];
    expect(isPathExcludedByList("/Users/alex/projects", exclusions)).toBe(true);
    expect(isPathExcludedByList("/Users/alex/projects/omnyo", exclusions)).toBe(
      true,
    );
    expect(isPathExcludedByList("/Users/alex/.omnyo", exclusions)).toBe(true);
    expect(isPathExcludedByList("/Users/alex/projects-other", exclusions)).toBe(
      false,
    );
  });
});

describe("discoverMacosSpotlightCandidates", () => {
  it("only probes onboarding choices, never Documents or broad roots", () => {
    const probed: string[] = [];

    const folders = discoverMacosSpotlightCandidates({
      homeDir: "/Users/test",
      dataDir: "/Users/test/.omnyo",
      onboarding: true,
      isDirectory: (path) => {
        probed.push(path);

        return true;
      },
      readdir: (path) => {
        probed.push(path);

        return [];
      },
      canonicalPath: (p) => p,
      directoryIdentity: () => null,
    });

    expect(folders.map((f) => f.label)).toEqual(
      expect.arrayContaining([
        "~/.omnyo",
        "~/.npm",
        "~/Library/Developer/Xcode/DerivedData",
      ]),
    );
    expect(
      probed.some((path) =>
        /\/(Documents|projects|Library\/Caches)(\/|$)/u.test(path),
      ),
    ).toBe(false);
  });

  it("discovers existing code, worktree, omnyo, cache, and Documents git repo folders without excluding protected roots", async () => {
    const root = await makeTempDir("omnyo-spotlight-discover-");
    const homeDir = join(root, "home");
    const dataDir = join(homeDir, ".omnyo");

    await Promise.all([
      mkdir(join(homeDir, "projects", "omnyo"), { recursive: true }),
      mkdir(join(homeDir, "worktrees"), { recursive: true }),
      mkdir(join(homeDir, "scratch"), { recursive: true }),
      mkdir(dataDir, { recursive: true }),
      mkdir(join(homeDir, ".cargo"), { recursive: true }),
      mkdir(join(homeDir, "Documents", "Codex"), { recursive: true }),
      mkdir(join(homeDir, "Documents", "MyGame", ".git"), { recursive: true }),
      mkdir(join(homeDir, "Documents", "Taxes"), { recursive: true }),
      mkdir(join(homeDir, "Library", "Developer"), { recursive: true }),
      mkdir(join(homeDir, "Library", "Application Support", "Omnyo"), {
        recursive: true,
      }),
    ]);

    const candidates = discoverMacosSpotlightCandidates({
      homeDir,
      dataDir,
      existingExclusions: [join(homeDir, "projects")],
    });

    const paths = candidates.map((entry) => entry.path);
    expect(paths).toContain(join(homeDir, "projects"));
    expect(paths).toContain(join(homeDir, "worktrees"));
    expect(paths).toContain(join(homeDir, "scratch"));
    expect(paths).toContain(dataDir);
    expect(paths).toContain(join(homeDir, ".cargo"));
    expect(paths).toContain(join(homeDir, "Documents", "Codex"));
    expect(paths).toContain(join(homeDir, "Documents", "MyGame"));
    expect(paths).toContain(join(homeDir, "Library", "Developer"));
    expect(paths).toContain(
      join(homeDir, "Library", "Application Support", "Omnyo"),
    );

    expect(paths).not.toContain(homeDir);
    expect(paths).not.toContain(join(homeDir, "Documents"));
    expect(paths).not.toContain(join(homeDir, "Documents", "Taxes"));
    expect(paths).not.toContain(join(homeDir, "Library"));

    const projectsEntry = candidates.find(
      (entry) => entry.path === join(homeDir, "projects"),
    );

    expect(projectsEntry?.excluded).toBe(true);
    expect(projectsEntry?.label).toBe("~/projects");
  });
});

describe("inspectMacosSpotlight", () => {
  it("returns non-applicable empty status on non-macOS hosts", async () => {
    const result = await inspectMacosSpotlight({
      dataDir: "/tmp/omnyo",
      platform: "linux",
    });

    expect(result.platform).toBe("linux");
    expect(result.indexingState).toBe("unknown");
    expect(result.recommendedFolders).toEqual([]);
    expect(result.canApplyInApp).toBe(false);
  });

  it("uses persisted state snapshot when VolumeConfiguration.plist is unreadable without root", async () => {
    const root = await makeTempDir("omnyo-spotlight-inspect-");
    const homeDir = join(root, "home");
    const dataDir = join(root, "data");
    const backupsDir = join(dataDir, "backups", "spotlight");

    await Promise.all([
      mkdir(join(homeDir, "projects"), { recursive: true }),
      mkdir(join(homeDir, "worktrees"), { recursive: true }),
      mkdir(backupsDir, { recursive: true }),
    ]);

    const backupFile = join(
      backupsDir,
      "VolumeConfiguration.2026-12-09T12-00-00-000Z.plist",
    );

    await writeFile(backupFile, "<plist/>", "utf8");

    const status = await inspectMacosSpotlight({
      dataDir,
      homeDir,
      platform: "darwin",
      isExecutable: () => true,
      readMdutilStatus: async () => "/:\n\tIndexing and searching disabled.\n",
      readPlistExclusions: async () => null,
      readStateSnapshot: async () => ({
        updatedAt: "2026-12-09T12:00:00.000Z",
        backupPath: backupFile,
        exclusions: [join(homeDir, "projects")],
      }),
    });

    expect(status.indexingState).toBe("disabled");
    expect(status.exclusionsReadable).toBe(false);
    expect(status.latestBackup?.backupPath).toBe(backupFile);

    const projects = status.recommendedFolders.find(
      (folder) => folder.path === join(homeDir, "projects"),
    );

    const worktrees = status.recommendedFolders.find(
      (folder) => folder.path === join(homeDir, "worktrees"),
    );

    expect(projects?.excluded).toBe(true);
    expect(worktrees?.excluded).toBe(false);
    expect(status.pendingCount).toBeGreaterThanOrEqual(1);
  });
});

describe("applyMacosSpotlightExclusions & restoreMacosSpotlightBackup", () => {
  it("refuses to exclude protected root directories", async () => {
    const root = await makeTempDir("omnyo-spotlight-guard-");
    const homeDir = join(root, "home");
    await mkdir(join(homeDir, "Documents"), { recursive: true });

    await expect(
      applyMacosSpotlightExclusions({
        dataDir: join(root, "data"),
        homeDir,
        platform: "darwin",
        paths: [join(homeDir, "Documents")],
        runAdminScript: vi.fn(),
      }),
    ).rejects.toThrow(/protected macOS root/u);
  });

  it("returns cancelled when the user dismisses the macOS admin prompt", async () => {
    const root = await makeTempDir("omnyo-spotlight-cancel-");
    const homeDir = join(root, "home");
    await mkdir(join(homeDir, "projects"), { recursive: true });

    const result = await applyMacosSpotlightExclusions({
      dataDir: join(root, "data"),
      homeDir,
      platform: "darwin",
      paths: [join(homeDir, "projects")],
      runAdminScript: async () => {
        throw new Error("execution error: User canceled. (-128)");
      },
    });

    expect(result.status).toBe("cancelled");
    expect(result.addedPaths).toEqual([]);
  });

  it("rejects restoring a backup outside Omnyo's spotlight backups directory", async () => {
    const root = await makeTempDir("omnyo-spotlight-restore-guard-");
    const outsideFile = join(root, "VolumeConfiguration.evil.plist");
    await writeFile(outsideFile, "<plist/>", "utf8");

    await expect(
      restoreMacosSpotlightBackup({
        dataDir: join(root, "data"),
        platform: "darwin",
        backupPath: outsideFile,
        lintPlist: async () => undefined,
        runAdminScript: vi.fn(),
      }),
    ).rejects.toThrow(/Spotlight backups folder/u);
  });

  it.skipIf(process.platform !== "darwin")(
    "backs up, merges spaced paths into a plist with plutil, validates, and persists state.json",
    async () => {
      const root = await makeTempDir("omnyo-spotlight-live-plist-");
      const homeDir = join(root, "home");
      const dataDir = join(root, "data");
      const plistPath = join(root, "VolumeConfiguration.plist");
      const spacedRepo = join(homeDir, "Documents", "Corporate Empire Clicker");

      await Promise.all([
        mkdir(join(homeDir, "projects"), { recursive: true }),
        mkdir(spacedRepo, { recursive: true }),
      ]);

      await writeFile(
        plistPath,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
          '<plist version="1.0">',
          "<dict>",
          "  <key>SomeDate</key>",
          "  <date>2025-07-05T00:00:00Z</date>",
          "  <key>Exclusions</key>",
          "  <array>",
          "    <string>/Users/existing/one</string>",
          "  </array>",
          "</dict>",
          "</plist>",
        ].join("\n"),
        "utf8",
      );

      const applyResult = await applyMacosSpotlightExclusions({
        dataDir,
        homeDir,
        platform: "darwin",
        plistPath,
        paths: [join(homeDir, "projects"), spacedRepo],
        enableIndexing: false,
        rebuildIndex: false,
        runAdminScript: async (shellCommand) => {
          const argsMatch = shellCommand.match(/'([^']+)'/gu) ?? [];
          const args = argsMatch.map((entry) => entry.slice(1, -1));
          const [scriptPath, plist, backup, targets, mergeJs, report] = args;

          if (
            !scriptPath ||
            !plist ||
            !backup ||
            !targets ||
            !mergeJs ||
            !report
          ) {
            throw new Error("Unexpected script arguments");
          }

          await execFileAsync("/bin/cp", ["-p", plist, backup]);
          const existingJson = join(root, "existing.json");
          const mergedJson = join(root, "merged.json");
          await execFileAsync("/usr/bin/plutil", [
            "-extract",
            "Exclusions",
            "json",
            "-o",
            existingJson,
            plist,
          ]);
          await execFileAsync("/usr/bin/osascript", [
            "-l",
            "JavaScript",
            mergeJs,
            existingJson,
            targets,
            mergedJson,
            report,
          ]);
          const mergedContent = await readFile(mergedJson, "utf8");
          await execFileAsync("/usr/bin/plutil", [
            "-replace",
            "Exclusions",
            "-json",
            mergedContent,
            plist,
          ]);
          await execFileAsync("/usr/bin/plutil", ["-lint", plist]);
          await writeFile(`${report}.meta`, "1\n1\n", "utf8");
        },
      });

      expect(applyResult.status).toBe("applied");
      expect(applyResult.addedPaths).toEqual([
        join(homeDir, "projects"),
        spacedRepo,
      ]);
      expect(applyResult.totalExclusions).toBe(3);
      expect(applyResult.backupPath).not.toBeNull();

      const { stdout: extracted } = await execFileAsync("/usr/bin/plutil", [
        "-extract",
        "Exclusions",
        "json",
        "-o",
        "-",
        plistPath,
      ]);

      expect(JSON.parse(extracted)).toEqual([
        "/Users/existing/one",
        join(homeDir, "projects"),
        spacedRepo,
      ]);

      const stateRaw = await readFile(
        join(dataDir, "backups", "spotlight", "state.json"),
        "utf8",
      );

      expect(JSON.parse(stateRaw).exclusions).toContain(spacedRepo);
    },
  );
});
