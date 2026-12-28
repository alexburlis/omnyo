import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const APPROVAL_LOCK_STALE_MS = 30_000;

const APPROVAL_LOCK_TIMEOUT_MS = 5_000;

export function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

export async function writeApprovalJson(
  path: string,
  value: unknown,
  check?: () => Promise<void>,
) {
  await mkdir(dirname(path), { recursive: true });
  const tempPath = `${path}.omnyo-${process.pid}-${randomBytes(6).toString("hex")}.tmp`;

  try {
    await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    await check?.();
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

export async function acquireApprovalLock(
  path: string,
): Promise<() => Promise<void>> {
  const lockPath = `${path}.omnyo-lock`;
  const deadline = Date.now() + APPROVAL_LOCK_TIMEOUT_MS;
  await mkdir(dirname(path), { recursive: true });

  for (;;) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out updating MCP approvals: ${path}`);
    }

    try {
      await mkdir(lockPath, { mode: 0o700 });

      return () => rmdir(lockPath);
    } catch (error) {
      if (
        errorCode(error) !== "EEXIST" &&
        !(process.platform === "win32" && errorCode(error) === "EPERM")
      ) {
        throw error;
      }
    }

    try {
      const lockStat = await stat(lockPath);

      if (Date.now() - lockStat.mtimeMs > APPROVAL_LOCK_STALE_MS) {
        await rmdir(lockPath);
        continue;
      }
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
        continue;
      }

      throw error;
    }

    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
}
