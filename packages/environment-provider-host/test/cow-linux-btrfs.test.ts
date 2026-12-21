import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLinuxBtrfsBackend } from "../src/cow-workspace/backends/linux-btrfs.js";
import type { CommandRunner } from "../src/cow-workspace/backends/types.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("Linux Btrfs backend", () => {
  it("runs probe, subvolume create, ro seal, snapshot, measure, and delete commands", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-btrfs-"));
    dirs.push(dir);
    const calls: string[] = [];

    const runCommand: CommandRunner = async (cmd, args) => {
      calls.push(`${cmd} ${args.join(" ")}`);

      if (cmd === "stat") {
        return { stdout: "btrfs\n", stderr: "", exitCode: 0 };
      }

      if (cmd === "btrfs" && args[0] === "--version") {
        return { stdout: "btrfs-progs v6.10\n", stderr: "", exitCode: 0 };
      }

      if (cmd === "btrfs" && args[1] === "show") {
        return {
          stdout: "  Referenced: 1048576\n  Exclusive: 4096\n",
          stderr: "",
          exitCode: 0,
        };
      }

      return { stdout: "", stderr: "", exitCode: 0 };
    };

    const backend = createLinuxBtrfsBackend({ platform: "linux", runCommand });
    const probe = await backend.probe(dir);
    expect(probe.supported).toBe(true);

    const baseSub = path.join(dir, "base.btrfs");
    const cloneSub = path.join(dir, "clone.btrfs");
    const mp = path.join(dir, "mp");

    await backend.createBlankImage({
      imagePath: baseSub,
      virtualSizeBytes: 1024 * 1024,
      volumeName: "test",
    });
    await backend.sealBaseImage!(baseSub);
    await backend.cloneImage({
      sourceImagePath: baseSub,
      targetImagePath: cloneSub,
    });

    const mounted = await backend.mountImage({
      imagePath: cloneSub,
      mountPoint: mp,
    });

    expect(mounted.mounted).toBe(true);
    const storage = await backend.measureImageStorage(cloneSub);
    expect(storage.privateBytes).toBe(4096);
    await backend.unmountImage({
      mountPoint: mp,
      devicePath: null,
      imagePath: cloneSub,
    });
    await backend.removeImage(cloneSub);

    expect(calls).toEqual([
      `stat -f -c %T ${dir}`,
      "btrfs --version",
      `btrfs subvolume create ${baseSub}`,
      `btrfs property set -ts ${baseSub} ro true`,
      `btrfs subvolume snapshot ${baseSub} ${cloneSub}`,
      `btrfs subvolume show ${cloneSub}`,
      `btrfs property set -ts ${cloneSub} ro false`,
      `btrfs subvolume delete ${cloneSub}`,
    ]);
  });

  it("reports unsupported on non-linux platforms or non-btrfs filesystems", async () => {
    const macBackend = createLinuxBtrfsBackend({ platform: "darwin" });
    expect((await macBackend.probe("/tmp")).supported).toBe(false);

    const ext4Backend = createLinuxBtrfsBackend({
      platform: "linux",
      runCommand: async () => ({
        stdout: "ext2/ext3\n",
        stderr: "",
        exitCode: 0,
      }),
    });

    expect((await ext4Backend.probe("/tmp")).supported).toBe(false);
  });
});
