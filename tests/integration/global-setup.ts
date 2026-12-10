import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { listOpenFilePids, readPositivePidFile } from "@omnyo/test-helpers";
import { buildScriptedEchoProviderArtifact } from "../../apps/server/test/helpers/provider-registry.js";
import { isNodeError, removePathWithRetry } from "./helpers/remove-path.js";

const INTEGRATION_TMP_PREFIX = "omnyo-integration-";

const STALE_TMP_ROOT_AGE_MS = 60 * 60_000;

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    if (isNodeError(error) && error.code === "ESRCH") {
      return false;
    }

    throw error;
  }
}

async function killProcess(pid: number): Promise<void> {
  if (!isProcessAlive(pid)) {
    return;
  }

  process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 5_000;

  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (!isProcessAlive(pid)) {
    return;
  }

  process.kill(pid, "SIGKILL");
}

async function cleanupTmpRoot(tmpRoot: string): Promise<void> {
  const openFilePids = new Set(await listOpenFilePids(tmpRoot));

  for (const pid of openFilePids) {
    await killProcess(pid).catch(() => undefined);
  }

  await removePathWithRetry(tmpRoot);
}

async function listIntegrationTmpRoots(): Promise<string[]> {
  const entries = await fs.readdir(tmpdir(), { withFileTypes: true });

  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.startsWith(INTEGRATION_TMP_PREFIX),
    )
    .map((entry) => path.join(tmpdir(), entry.name));
}

async function cleanupStaleTmpRoots(): Promise<void> {
  const now = Date.now();
  const tmpRoots = await listIntegrationTmpRoots();

  await Promise.all(
    tmpRoots.map(async (tmpRoot) => {
      const metadata = await fs.stat(tmpRoot).catch(() => null);

      if (!metadata || now - metadata.mtimeMs < STALE_TMP_ROOT_AGE_MS) {
        return;
      }

      const parentPid = await readPositivePidFile(
        path.join(tmpRoot, "parent.pid"),
      );

      if (parentPid && isProcessAlive(parentPid)) {
        return;
      }

      await cleanupTmpRoot(tmpRoot).catch(() => undefined);
    }),
  );
}

export default async function globalSetup(): Promise<void> {
  await Promise.all([
    buildScriptedEchoProviderArtifact(),
    cleanupStaleTmpRoots(),
  ]);
}
