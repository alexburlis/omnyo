import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomicWriteJson,
  checkBackingStorageAdmission,
  CowWorkspaceEngine,
  COW_IMAGE_METADATA_FILE,
  COW_SCHEMA_VERSION,
  hashRepoIdentity,
  type CommandRunner,
  type CowWorkspaceInstance,
} from "../src/cow-workspace/index.js";

const execFileAsync = promisify(execFile);

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeRepo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-rec-"));
  dirs.push(root);
  const repo = path.join(root, "repo");
  await fs.mkdir(repo);
  await execFileAsync("git", ["init", "--initial-branch=main"], { cwd: repo });
  await fs.writeFile(path.join(repo, "hello.txt"), "hello\n");
  await execFileAsync("git", ["add", "."], { cwd: repo });
  await execFileAsync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-m",
      "init",
    ],
    { cwd: repo },
  );

  const head = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repo })
  ).stdout.trim();

  const commonDir = await fs.realpath(
    (
      await execFileAsync(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd: repo },
      )
    ).stdout.trim(),
  );

  return { root, repo, head, commonDir, cowRoot: path.join(root, "cow") };
}

function makeFakeBtrfsRunner(
  mountedPaths: Set<string>,
  failUnmount: { value: boolean },
): CommandRunner {
  return async (cmd, args) => {
    if (cmd === "stat") {
      return { stdout: "btrfs\n", stderr: "", exitCode: 0 };
    }

    if (cmd === "btrfs" && args[0] === "--version") {
      return { stdout: "btrfs-progs v6.10\n", stderr: "", exitCode: 0 };
    }

    if (cmd === "btrfs" && args[1] === "create") {
      await fs.mkdir(args[2]!, { recursive: true });
      mountedPaths.add(args[2]!);
    }

    if (cmd === "btrfs" && args[1] === "snapshot") {
      await fs.cp(args[2]!, args[3]!, { recursive: true });
      mountedPaths.add(args[3]!);
    }

    if (cmd === "btrfs" && args[1] === "delete") {
      if (failUnmount.value) {
        throw new Error("busy");
      }

      await fs.rm(args[2]!, { recursive: true, force: true });
      mountedPaths.delete(args[2]!);
    }

    return { stdout: "", stderr: "", exitCode: 0 };
  };
}

describe("CowWorkspaceEngine recovery and rollback", () => {
  it("remounts ready instances whose symlink mount vanished, retires retiring instances, and cleans cloning instances", async () => {
    const { root, repo, head, commonDir, cowRoot } = await makeRepo();
    const mountedPaths = new Set<string>();
    const failUnmount = { value: false };

    const engine = new CowWorkspaceEngine({
      cowRoot,
      storageGuardBypassForTests: true,
      backendOptions: {
        preferredKind: "linux-btrfs",
        platform: "linux",
        runCommand: makeFakeBtrfsRunner(mountedPaths, failUnmount),
      },
      inspectProcesses: async () => ({ kind: "idle", message: "idle" }),
    });

    await engine.store.ensureLayout();
    const repoHash = hashRepoIdentity(commonDir);
    const baseImage = path.join(cowRoot, "bases", repoHash, "1.btrfs");
    await fs.mkdir(path.join(baseImage, "repo"), { recursive: true });
    await atomicWriteJson(path.join(baseImage, COW_IMAGE_METADATA_FILE), {
      schemaVersion: COW_SCHEMA_VERSION,
      baseId: "base-1",
      repoHash,
      generation: 1,
      repoDirName: "repo",
      sealedCommit: head,
      lockfileFingerprint: "0".repeat(64),
      setupFingerprint: "0".repeat(64),
      generatedInputsFingerprint: "0".repeat(64),
      setupScriptSha256: null,
      setupRanInBase: false,
      dependenciesPrepared: false,
      presealedIgnoredPaths: [],
      relocation: null,
      createdAt: new Date().toISOString(),
    });

    const retiringImage = path.join(cowRoot, "instances", "ws-retiring.btrfs");
    await fs.mkdir(retiringImage, { recursive: true });

    const retiring: CowWorkspaceInstance = {
      schemaVersion: COW_SCHEMA_VERSION,
      instanceId: "ws-retiring",
      baseId: "base-1",
      repoHash,
      sourcePath: repo,
      commonDir,
      backendKind: "linux-btrfs",
      phase: "retiring",
      imagePath: retiringImage,
      mountPoint: path.join(root, "mp-retiring"),
      worktreePath: path.join(root, "mp-retiring", "repo"),
      repoDirName: "repo",
      branchName: "feat/retiring",
      baseCommit: head,
      targetCommit: head,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      gitDir: null,
      presealedIgnoredPaths: [],
      setupSatisfied: false,
      sync: null,
      ownership: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await engine.store.saveInstance(retiring);

    const cloningImage = path.join(cowRoot, "instances", "ws-cloning.btrfs");
    await fs.mkdir(cloningImage, { recursive: true });

    const cloning: CowWorkspaceInstance = {
      ...retiring,
      instanceId: "ws-cloning",
      phase: "cloning",
      imagePath: cloningImage,
      mountPoint: path.join(root, "mp-cloning"),
      worktreePath: path.join(root, "mp-cloning", "repo"),
    };

    await engine.store.saveInstance(cloning);

    const recovered = await engine.reconcileAll();
    expect(recovered.retired).toEqual(["ws-retiring"]);
    expect(recovered.cleaned).toEqual(["ws-cloning"]);
    expect(await engine.store.readInstance("ws-retiring")).toBeNull();
    expect(await engine.store.readInstance("ws-cloning")).toBeNull();
  });

  it("holds ready macOS instance whose backing mount is missing and enforces storage-guard.json", async () => {
    const { root, repo, head, commonDir, cowRoot } = await makeRepo();
    const fakeHome = path.join(root, "home");
    await fs.mkdir(path.join(fakeHome, ".omnyo"), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, ".omnyo", "storage-guard.json"),
      JSON.stringify({ minimumFreePercent: 99 }),
    );

    await expect(
      checkBackingStorageAdmission({
        backingDir: root,
        requiredBytes: 1024,
        homeDir: fakeHome,
      }),
    ).rejects.toThrow(/Backing storage pressure/u);

    const engine = new CowWorkspaceEngine({
      cowRoot,
      storageGuardBypassForTests: true,
      backendOptions: {
        preferredKind: "linux-btrfs",
        platform: "linux",
        runCommand: async (cmd, args) => {
          if (cmd === "stat")
            return { stdout: "btrfs\n", stderr: "", exitCode: 0 };

          if (cmd === "btrfs" && args[0] === "--version") {
            return { stdout: "btrfs-progs v6.10\n", stderr: "", exitCode: 0 };
          }

          return makeFakeBtrfsRunner(new Set<string>(), { value: false })(
            cmd,
            args,
          );
        },
      },
      inspectProcesses: async () => ({ kind: "idle", message: "idle" }),
    });

    await engine.store.ensureLayout();
    const repoHash = hashRepoIdentity(commonDir);
    const mp = path.join(root, "mp-ready");
    const wt = path.join(mp, "repo");
    const img = path.join(cowRoot, "instances", "ws-ready.btrfs");
    await fs.mkdir(mp, { recursive: true });
    await fs.mkdir(img, { recursive: true });

    const instance: CowWorkspaceInstance = {
      schemaVersion: COW_SCHEMA_VERSION,
      instanceId: "ws-ready",
      baseId: "base-1",
      repoHash,
      sourcePath: repo,
      commonDir,
      backendKind: "macos-asif",
      phase: "ready",
      imagePath: img,
      mountPoint: mp,
      worktreePath: wt,
      repoDirName: "repo",
      branchName: "feat/ready",
      baseCommit: head,
      targetCommit: head,
      devicePath: "/dev/disk999",
      volumeDevicePath: "/dev/disk1000s1",
      volumeUuid: null,
      gitDir: null,
      presealedIgnoredPaths: [],
      setupSatisfied: false,
      sync: null,
      ownership: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await engine.store.saveInstance(instance);

    const broken = await engine.reconcileAll();
    expect(broken.held).toHaveLength(1);
    expect(broken.held[0]?.instanceId).toBe("ws-ready");
  });

  it("rolls retiring workspace back to ready when unmount fails", async () => {
    const { root, repo, head, commonDir, cowRoot } = await makeRepo();
    const repoHash = hashRepoIdentity(commonDir);
    const mp = path.join(root, "mp-busy");
    const wt = path.join(mp, "repo");
    const img = path.join(cowRoot, "instances", "ws-busy.btrfs");
    await fs.mkdir(mp, { recursive: true });
    await fs.mkdir(img, { recursive: true });

    const engine = new CowWorkspaceEngine({
      cowRoot,
      storageGuardBypassForTests: true,
      backendOptions: {
        preferredKind: "macos-asif",
        platform: "darwin",
        darwinRelease: "26.0.0",
        runCommand: async (cmd, args) => {
          if (cmd === "df") {
            return {
              stdout:
                "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk3s5 100 50 50 50% /System/Volumes/Data\n",
              stderr: "",
              exitCode: 0,
            };
          }

          if (cmd === "diskutil" && args[0] === "info") {
            return {
              stdout:
                '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>FilesystemType</key><string>apfs</string></dict></plist>',
              stderr: "",
              exitCode: 0,
            };
          }

          if (cmd === "diskutil" && args[0] === "image") {
            return { stdout: "", stderr: "", exitCode: 0 };
          }

          if (cmd === "diskutil" && args[0] === "unmount") {
            return { stdout: "", stderr: "Volume busy", exitCode: 1 };
          }

          if (cmd === "hdiutil" && args[0] === "info") {
            return {
              stdout: `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>images</key><array><dict><key>image-path</key><string>${img}</string><key>system-entities</key><array><dict><key>content-hint</key><string>GUID_partition_scheme</string><key>dev-entry</key><string>disk99</string></dict><dict><key>content-hint</key><string>Apple_APFS_Volume</string><key>dev-entry</key><string>disk100s1</string><key>mount-point</key><string>${mp}</string></dict></array></dict></array></dict></plist>`,
              stderr: "",
              exitCode: 0,
            };
          }

          return { stdout: "", stderr: "", exitCode: 0 };
        },
      },
      inspectProcesses: async () => ({ kind: "idle", message: "idle" }),
    });

    await engine.store.ensureLayout();

    const instance: CowWorkspaceInstance = {
      schemaVersion: COW_SCHEMA_VERSION,
      instanceId: "ws-busy",
      baseId: "base-1",
      repoHash,
      sourcePath: repo,
      commonDir,
      backendKind: "macos-asif",
      phase: "ready",
      imagePath: img,
      mountPoint: mp,
      worktreePath: wt,
      repoDirName: "repo",
      branchName: "feat/busy",
      baseCommit: head,
      targetCommit: head,
      devicePath: "/dev/disk99",
      volumeDevicePath: "/dev/disk100s1",
      volumeUuid: null,
      gitDir: null,
      presealedIgnoredPaths: [],
      setupSatisfied: false,
      sync: null,
      ownership: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await engine.store.saveInstance(instance);

    await expect(
      engine.retireWorkspace({ targetOrId: "ws-busy", force: true }),
    ).rejects.toThrow(/Cannot unmount/u);
    const after = await engine.store.readInstance("ws-busy");
    expect(after?.phase).toBe("ready");
  });
});
