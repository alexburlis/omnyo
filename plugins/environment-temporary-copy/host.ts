import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { join, win32 } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { experimental_defineHostEntry } from "@omnyo/plugin-sdk/host";
import { temporaryCopyHostContract } from "./contract.js";
import {
  createAgentWorkspace,
  removeAgentWorkspace,
} from "./host/agent-workspace.js";
import {
  appendChunk,
  applyCopyBack,
  applyOriginPack,
  confirmCopyBack,
  copiesRoot,
  copyExists,
  listCopyRefs,
  listSideRefShas,
  materializeCopy,
  prepareOriginCheckout,
  readChunk,
  readOriginCheckout,
  recordUnsavedWork,
  relayDigest,
  relayRoot,
  removeCopy,
  removeOriginCheckout,
  requireCopyPath,
  resolveBaseCommit,
  sweepRelay,
  verifySnapshot,
  writeCopyBackPack,
  writeOriginPack,
  writeSnapshotPack,
} from "./host/copy.js";
import { checkWorkspacePrerequisites } from "./host/workspace.js";

const STALE_RELAY_MS = 24 * 60 * 60 * 1000;

const execute = promisify(execFile);

async function probe(command: string, args: string[]) {
  try {
    const result = await execute(command, args, {
      timeout: 5000,
      windowsHide: true,
    });

    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

async function setupShell() {
  if (process.platform !== "win32")
    return (await probe("bash", ["--version"])) ? "bash" : null;
  const shell = await probe("git", ["var", "GIT_SHELL_PATH"]);

  if (shell === null || !win32.isAbsolute(shell)) return null;
  const bash = win32.join(win32.dirname(shell), "bash.exe");

  return (await probe(bash, ["--version"])) ? bash : null;
}

async function hasIosRuntime() {
  const result = await probe("xcrun", ["simctl", "list", "runtimes", "--json"]);

  if (result === null) return false;

  try {
    const parsed = z
      .object({
        runtimes: z.array(
          z.object({ identifier: z.string(), isAvailable: z.boolean() }),
        ),
      })
      .parse(JSON.parse(result));

    return parsed.runtimes.some(
      (runtime) =>
        runtime.isAvailable &&
        runtime.identifier.startsWith(
          "com.apple.CoreSimulator.SimRuntime.iOS-",
        ),
    );
  } catch {
    return false;
  }
}

function relayFile(dataDir: string, snapshotId: string): string {
  return join(relayRoot(dataDir), `${snapshotId}.pack`);
}

export default experimental_defineHostEntry({
  contract: temporaryCopyHostContract,
  handlers: {
    async capabilities(input) {
      const apple = process.platform === "darwin";

      const [shell, developer, iosSimulator] = await Promise.all([
        setupShell(),
        apple && input.xcode ? probe("xcode-select", ["-p"]) : null,
        apple && input.simulator ? hasIosRuntime() : false,
      ]);

      return {
        version: 2 as const,
        platform: process.platform,
        setupShell: shell,
        xcode: developer !== null && !developer.includes("CommandLineTools"),
        iosSimulator,
        ...(input.agentWorkspace ? { agentWorkspace: true as const } : {}),
      };
    },
    createAgentWorkspace({ pathKey }, context) {
      return createAgentWorkspace(context.experimental_paths.dataDir, pathKey);
    },
    async removeAgentWorkspace(input, context) {
      await removeAgentWorkspace(context.experimental_paths.dataDir, input);

      return { ok: true as const };
    },
    async checkPrerequisites(input) {
      try {
        const commit = await resolveBaseCommit(input.sourcePath, input.branch);

        const result = await checkWorkspacePrerequisites({
          sourcePath: input.sourcePath,
          commit,
          includeLocalEdits: input.includeLocalEdits,
        });

        return result.ok && input.reportCommit ? { ...result, commit } : result;
      } catch (error) {
        return {
          ok: false,
          hasSetupHook: false,
          issues: [
            error instanceof Error
              ? error.message
              : "Could not inspect source repository prerequisites for a temporary copy.",
          ],
        };
      }
    },
    async createSnapshot(input, context) {
      const dataDir = context.experimental_paths.dataDir;
      await sweepRelay(dataDir, STALE_RELAY_MS, Date.now());
      const commit = await resolveBaseCommit(input.sourcePath, input.branch);

      const digest = await writeSnapshotPack({
        sourcePath: input.sourcePath,
        commit,
        includeLocalEdits: input.includeLocalEdits,
        packFile: relayFile(dataDir, input.snapshotId),
      });

      return { commit, ...digest };
    },
    async verifySnapshot(input, context) {
      await verifySnapshot({
        ...input,
        isolateIn: relayRoot(context.experimental_paths.dataDir),
      });

      return { ok: true as const };
    },
    relayDigest(input, context) {
      return relayDigest(
        relayFile(context.experimental_paths.dataDir, input.snapshotId),
        input.length,
      );
    },
    readRelay(input, context) {
      return readChunk(
        relayFile(context.experimental_paths.dataDir, input.snapshotId),
        input.offset,
        input.length,
      );
    },
    async appendRelay(input, context) {
      await appendChunk({
        file: relayFile(context.experimental_paths.dataDir, input.snapshotId),
        offset: input.offset,
        dataBase64: input.dataBase64,
        sha256: input.sha256,
      });

      return { ok: true as const };
    },
    async deleteRelay(input, context) {
      await rm(
        relayFile(context.experimental_paths.dataDir, input.snapshotId),
        {
          force: true,
        },
      );

      return { ok: true as const };
    },
    async materialize(input, context) {
      const dataDir = context.experimental_paths.dataDir;
      await sweepRelay(dataDir, STALE_RELAY_MS, Date.now());
      const path = join(copiesRoot(dataDir), input.pathKey);
      requireCopyPath(dataDir, path);

      await materializeCopy({
        packFile: relayFile(dataDir, input.snapshotId),
        digest: { size: input.size, sha256: input.sha256 },
        copyPath: path,
        branch: input.branch,
        baseRef: input.baseRef,
        baseCommit: input.baseCommit,
        workspace: input.workspace,
      });

      return input.workspace === undefined
        ? { path }
        : { path, verified: true as const };
    },
    async prepareCopyBack(input, context) {
      const dataDir = context.experimental_paths.dataDir;
      requireCopyPath(dataDir, input.path);
      await sweepRelay(dataDir, STALE_RELAY_MS, Date.now());

      const unsaved = input.recordUnsaved
        ? await recordUnsavedWork(input.path)
        : null;

      const refs = await listCopyRefs(
        input.path,
        input.baseRef,
        input.baseCommit,
      );

      const digest = await writeCopyBackPack({
        copyPath: input.path,
        baseCommit: input.baseCommit,
        refs,
        haves: input.haves,
        packFile: relayFile(dataDir, input.snapshotId),
      });

      return { refs, unsaved, ...digest };
    },
    prepareOriginCheckout(input, context) {
      return prepareOriginCheckout({
        dataDir: context.experimental_paths.dataDir,
        sourcePath: input.sourcePath,
        threadId: input.threadId,
        head: input.head,
        unsaved: input.unsaved,
        baseCommit: input.baseCommit,
      });
    },
    readOriginCheckout(input, context) {
      return readOriginCheckout({
        dataDir: context.experimental_paths.dataDir,
        sourcePath: input.sourcePath,
        threadId: input.threadId,
        base: input.base,
      });
    },
    writeOriginPack(input, context) {
      return writeOriginPack({
        sourcePath: input.sourcePath,
        tip: input.tip,
        base: input.base,
        packFile: relayFile(
          context.experimental_paths.dataDir,
          input.snapshotId,
        ),
      });
    },
    applyOriginPack(input, context) {
      const dataDir = context.experimental_paths.dataDir;
      requireCopyPath(dataDir, input.path);

      return applyOriginPack({
        copyPath: input.path,
        packFile: relayFile(dataDir, input.snapshotId),
        digest: { size: input.size, sha256: input.sha256 },
        tip: input.tip,
        expectedHead: input.expectedHead,
      });
    },
    removeOriginCheckout(input, context) {
      return removeOriginCheckout({
        dataDir: context.experimental_paths.dataDir,
        sourcePath: input.sourcePath,
        threadId: input.threadId,
      });
    },
    async listSideRefs(input) {
      return {
        shas: await listSideRefShas({
          sourcePath: input.sourcePath,
          threadId: input.threadId,
        }),
      };
    },
    async applyCopyBack(input, context) {
      const dataDir = context.experimental_paths.dataDir;
      await sweepRelay(dataDir, STALE_RELAY_MS, Date.now());

      return applyCopyBack({
        sourcePath: input.sourcePath,
        packFile: relayFile(dataDir, input.snapshotId),
        digest: { size: input.size, sha256: input.sha256 },
        threadId: input.threadId,
        branch: input.branch,
        baseCommit: input.baseCommit,
        refs: input.refs,
      });
    },
    async confirmCopyBack(input) {
      return {
        confirmed: await confirmCopyBack({
          sourcePath: input.sourcePath,
          threadId: input.threadId,
          baseCommit: input.baseCommit,
          refs: input.refs,
        }),
      };
    },
    async inspectCopy(input, context) {
      return {
        exists: await copyExists({
          dataDir: context.experimental_paths.dataDir,
          path: input.path,
        }),
      };
    },
    async removeCopy(input, context) {
      await removeCopy({
        dataDir: context.experimental_paths.dataDir,
        path: input.path,
        confirmed: input.confirmed,
      });

      return { ok: true as const };
    },
  },
});
