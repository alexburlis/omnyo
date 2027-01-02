import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  CowWorkspaceEngine,
  COW_IMAGE_METADATA_FILE,
  COW_INSTANCE_METADATA_FILE,
  COW_SETUP_SATISFIED_FILE,
  readSetupSatisfactionReceipt,
} from "omnyo-environment-provider-host/cow-workspace";
import {
  createWorktree,
  removeWorktree,
  repositoryOperation,
} from "./worktree.js";

const execFileAsync = promisify(execFile);

const activeCleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of activeCleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });

  return stdout.trim();
}

const isMacos26OrNewer =
  process.platform === "darwin" &&
  Number.parseInt(os.release().split(".")[0] ?? "0", 10) >= 25;

describe.skipIf(!isMacos26OrNewer)(
  "macOS APFS/ASIF copy-on-write workspace engine",
  () => {
    it("prepares a sealed base, forks isolated clones, relocates shims, applies deltas, recovers unmounts, and retires cleanly", async () => {
      const root = await fs.realpath(
        await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-int-")),
      );

      const sourcePath = path.join(root, "demo-repo");
      const cowRoot = path.join(root, "cow-store");
      const mountsRoot = path.join(root, "mounts");
      await Promise.all([fs.mkdir(sourcePath), fs.mkdir(mountsRoot)]);

      const engine = new CowWorkspaceEngine({
        cowRoot,
        storageGuardBypassForTests: true,
        inspectProcesses: async () => ({ kind: "idle", message: "idle" }),
      });

      const createdIds: string[] = [];
      let basePrepared = false;

      activeCleanups.push(async () => {
        for (const id of createdIds.reverse()) {
          await engine
            .retireWorkspace({ targetOrId: id, force: true })
            .catch(() => undefined);
        }

        if (basePrepared) {
          await engine
            .pruneBases({ sourcePath, keepCount: 0 })
            .catch(() => undefined);
        }

        await fs.rm(root, { recursive: true, force: true });
      });

      await git(sourcePath, "init", "--initial-branch=main");
      await fs.writeFile(
        path.join(sourcePath, ".gitignore"),
        "node_modules/\n.env\nlocal.txt\n",
      );
      await fs.writeFile(
        path.join(sourcePath, ".worktreeinclude"),
        "local.txt\n",
      );
      await fs.writeFile(path.join(sourcePath, "README.md"), "base\n");
      await fs.writeFile(path.join(sourcePath, "src.txt"), "v1\n");

      const setupScript = `#!/usr/bin/env bash
set -euo pipefail
ROOT="$(pwd)"
mkdir -p "$ROOT/node_modules/.bin" "$ROOT/node_modules/.pnpm/demo@1.0.0/node_modules/demo" "$ROOT/packages/sub/node_modules/.bin"
cat <<'EOF' > "$ROOT/node_modules/.pnpm/demo@1.0.0/node_modules/demo/index.js"
process.stdout.write(process.env.NODE_PATH || '');
EOF
cat <<EOF > "$ROOT/node_modules/.bin/demo"
#!/bin/sh
basedir=\\$(dirname "\\$(echo "\\$0" | sed -e 's,\\\\\\\\,/,g')")
case \\\`uname\\\` in
  *CYGWIN*|*MINGW*|*MSYS*) ;;
esac
export NODE_PATH="$ROOT/node_modules/.pnpm/demo@1.0.0/node_modules:$ROOT/node_modules/.pnpm/node_modules"
exec node "\\$basedir/../.pnpm/demo@1.0.0/node_modules/demo/index.js" "\\$@"
EOF
chmod +x "$ROOT/node_modules/.bin/demo"
echo "setup-ok" > "$ROOT/node_modules/.setup-marker"
`;

      await fs.writeFile(
        path.join(sourcePath, ".omnyo-env-setup.sh"),
        setupScript,
        {
          mode: 0o755,
        },
      );

      await git(sourcePath, "add", ".");
      await git(
        sourcePath,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "base",
      );
      await fs.writeFile(path.join(sourcePath, "local.txt"), "from-include\n");

      const base = await engine.prepareBaseImage({
        sourcePath,
        ref: "HEAD",
        prepareDependencies: "auto",
        virtualSizeBytes: 128 * 1024 * 1024,
      });

      basePrepared = true;

      expect(base.phase).toBe("sealed");
      expect(base.backendKind).toBe("macos-asif");
      expect(base.setupRanInBase).toBe(true);
      expect(base.dependenciesPrepared).toBe(true);
      expect(base.relocation?.rewrittenBins).toBe(1);
      expect(base.relocation?.verifiedClean).toBe(true);

      const clone1Target = path.join(mountsRoot, "c1", "demo-repo");

      const clone1 = await engine.forkWorkspace({
        sourcePath,
        targetPath: clone1Target,
        branchName: "feat/clone-1",
        baseRef: "HEAD",
        branchMode: "reset",
        basePolicy: "require-existing",
      });

      createdIds.push(clone1.instanceId);

      const clone2Target = path.join(mountsRoot, "c2", "demo-repo");

      const clone2 = await engine.forkWorkspace({
        sourcePath,
        targetPath: clone2Target,
        branchName: "feat/clone-2",
        baseRef: "HEAD",
        branchMode: "reset",
        basePolicy: "require-existing",
      });

      createdIds.push(clone2.instanceId);

      expect(clone1.setupSatisfied).toBe(true);
      expect(
        await fs.lstat(path.join(clone1.mountPoint, COW_IMAGE_METADATA_FILE)),
      ).toBeTruthy();
      expect(
        await fs.lstat(
          path.join(clone1.mountPoint, COW_INSTANCE_METADATA_FILE),
        ),
      ).toBeTruthy();
      expect(
        await fs.lstat(path.join(clone1.mountPoint, COW_SETUP_SATISFIED_FILE)),
      ).toBeTruthy();

      const receipt = await readSetupSatisfactionReceipt(clone1.worktreePath);
      expect(receipt?.baseId).toBe(base.baseId);
      expect(receipt?.head).toBe(base.sealedCommit);

      const verify1 = await engine.verifyWorkspace(clone1.instanceId);
      expect(verify1.ok).toBe(true);
      expect(verify1.gitRegistered).toBe(true);
      expect(verify1.relocationClean).toBe(true);
      expect(verify1.imageStorage.privateBytes).toBeLessThan(
        base.physicalBytes === 0 ? 16 * 1024 * 1024 : base.physicalBytes,
      );

      const { stdout: shimOut } = await execFileAsync(
        path.join(clone1.worktreePath, "node_modules", ".bin", "demo"),
        [],
        { cwd: clone1.worktreePath },
      );

      expect(shimOut).toContain(clone1.worktreePath);
      expect(shimOut).not.toContain(path.join(cowRoot, "staging"));

      await fs.writeFile(
        path.join(clone1.worktreePath, "src.txt"),
        "edited-in-clone-1\n",
      );
      expect(
        await fs.readFile(path.join(clone2.worktreePath, "src.txt"), "utf8"),
      ).toBe("v1\n");
      expect(await fs.readFile(path.join(sourcePath, "src.txt"), "utf8")).toBe(
        "v1\n",
      );

      await fs.writeFile(
        path.join(sourcePath, "src.txt"),
        "v2-source-commit\n",
      );
      await git(sourcePath, "add", "src.txt");
      await git(
        sourcePath,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "source delta",
      );

      const clone3Target = path.join(mountsRoot, "c3", "demo-repo");

      const clone3 = await engine.forkWorkspace({
        sourcePath,
        targetPath: clone3Target,
        branchName: "feat/clone-3",
        baseRef: "HEAD",
        branchMode: "reset",
        basePolicy: "require-existing",
      });

      createdIds.push(clone3.instanceId);

      expect(clone3.sync?.kind).toBe("source-only");
      expect(clone3.sync?.appliedCommitDelta).toBe(true);
      expect(
        await fs.readFile(path.join(clone3.worktreePath, "src.txt"), "utf8"),
      ).toBe("v2-source-commit\n");

      await execFileAsync("diskutil", ["unmount", clone1.mountPoint]);

      if (clone1.devicePath) {
        await execFileAsync("diskutil", ["eject", clone1.devicePath]).catch(
          () => undefined,
        );
      }

      const recovered = await engine.reconcileAll();
      expect(recovered.remounted).toContain(clone1.instanceId);
      expect(
        await fs.readFile(path.join(clone1.worktreePath, "src.txt"), "utf8"),
      ).toBe("edited-in-clone-1\n");

      await expect(
        engine.retireWorkspace({ targetOrId: clone1.instanceId, force: false }),
      ).rejects.toThrow(/uncommitted/u);

      await fs.writeFile(path.join(clone1.worktreePath, "src.txt"), "v1\n");
      await fs.writeFile(path.join(clone1.worktreePath, ".env"), "SECRET=1\n");
      await expect(
        engine.retireWorkspace({ targetOrId: clone1.instanceId, force: false }),
      ).rejects.toThrow(/ignored/u);
      await fs.rm(path.join(clone1.worktreePath, ".env"));

      const wtTarget = path.join(mountsRoot, "plugin-wt", "demo-repo");

      const createArgs = {
        sourcePath,
        targetPath: wtTarget,
        completionPath: `${wtTarget}.completed`,
        ownWorktreesRoot: mountsRoot,
        branchName: "feat/plugin-wt",
        baseBranch: { kind: "ref", ref: "main" },
        branchMode: "reset",
        cowEngine: engine,
        cowImageWorktrees: true,
      } as const;

      const pluginCreated = await createWorktree(createArgs);
      const pluginId = pluginCreated.cowWorkspace?.instanceId;

      if (!pluginId) throw new Error("Missing worktree image");
      createdIds.push(pluginId);

      expect(pluginCreated.cowWorkspace?.backendKind).toBe("macos-asif");

      expect(await readSetupSatisfactionReceipt(wtTarget)).toBeNull();

      await execFileAsync("diskutil", ["unmount", path.dirname(wtTarget)]);
      const retried = await createWorktree(createArgs);
      expect(retried.cowWorkspace?.instanceId).toBe(pluginId);
      expect(await fs.readFile(path.join(wtTarget, "local.txt"), "utf8")).toBe(
        "from-include\n",
      );
      await expect(
        removeWorktree({
          path: wtTarget,
          completionPath: `${wtTarget}.completed`,
          stopWorkspaceProcesses: false,
          cowEngine: engine,
        }),
      ).rejects.toThrow(/ignored/u);
      await fs.rm(path.join(wtTarget, "local.txt"));
      await removeWorktree({
        path: wtTarget,
        completionPath: `${wtTarget}.completed`,
        stopWorkspaceProcesses: false,
        cowEngine: engine,
      });

      createdIds.pop();
      expect(await engine.findInstanceByWorktreePath(wtTarget)).toBeNull();

      const signal = new AbortController().signal;
      const memberOptions = { cowEngine: engine, cowImageWorktrees: true };

      const preview = await repositoryOperation(
        {
          kind: "preview",
          members: [
            {
              id: "14a3df14-cc27-450c-97a3-4f3d9d2b3a5f",
              label: "Member",
              source: sourcePath,
              base: "main",
              branch: "feat/member",
              ownership: "create",
              remote: "local",
            },
            {
              id: "c73d6f46-558c-44d0-9088-f61e001e688d",
              label: "Existing checkout",
              source: clone2.worktreePath,
              base: "main",
              branch: "feat/clone-2",
              ownership: "adopt",
              remote: "local",
            },
          ],
        },
        root,
        signal,
        memberOptions,
      );

      if (preview.kind !== "preview") throw new Error("Cannot preview member");
      const member = preview.members[0]!;

      const ready = await repositoryOperation(
        { kind: "prepare", member },
        root,
        signal,
        memberOptions,
      );

      if (ready.kind !== "ready") throw new Error("Cannot create member");
      const memberImage = await engine.findInstanceByWorktreePath(member.path);

      if (!memberImage) throw new Error("Missing member image");
      createdIds.push(memberImage.instanceId);

      const operation = (kind: "inspect" | "remove") =>
        repositoryOperation(
          { kind, member, receipt: ready.receipt, expectedHead: member.pin },
          root,
          signal,
          memberOptions,
        );

      expect(await operation("inspect")).toMatchObject({
        kind: "inspected",
        dirty: false,
      });
      const extra = path.join(member.path, "local.txt");
      await fs.writeFile(extra, "retain");
      expect((await operation("remove")).kind).toBe("failed");
      expect(await fs.readFile(extra, "utf8")).toBe("retain");
      await fs.rm(extra);
      expect((await operation("remove")).kind).toBe("removed");
      createdIds.pop();
      expect(await engine.findInstanceByWorktreePath(member.path)).toBeNull();

      for (const id of createdIds.splice(0).reverse()) {
        await engine.retireWorkspace({ targetOrId: id, force: false });
      }

      const { stdout: hdiutilOut } = await execFileAsync("hdiutil", ["info"]);
      expect(hdiutilOut).not.toContain(root);

      const listOut = await git(sourcePath, "worktree", "list");
      expect(listOut).not.toContain(mountsRoot);
    }, 180_000);
  },
);
