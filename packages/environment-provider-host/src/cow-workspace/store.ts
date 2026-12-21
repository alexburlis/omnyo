import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { withProcessLocalQueuedLocks } from "../process-local-lock.js";
import {
  baseImageManifestSchema,
  cowWorkspaceInstanceSchema,
  currentBasePointerSchema,
  type BaseImageManifest,
  type CorruptManifestRecord,
  type CowWorkspaceInstance,
  type CurrentBasePointer,
} from "./types.js";

const LOCK_STALE_MS = 10 * 60_000;

const LOCK_POLL_MS = 40;

const LOCK_TIMEOUT_MS = 60_000;

const lockOwnerSchema = z
  .object({
    pid: z.number().int().positive(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return isNodeError(error, "EPERM");
  }
}

export function hashRepoIdentity(commonDir: string): string {
  return createHash("sha256")
    .update(path.resolve(commonDir))
    .digest("hex")
    .slice(0, 24);
}

/**
 * Ensures an owner-private directory exists with mode 0700.
 */
export async function ensurePrivateDir(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dirPath);

  if (!stat.isDirectory()) {
    throw new Error(`Expected directory at ${dirPath}`);
  }

  if (
    process.platform !== "win32" &&
    typeof process.getuid === "function" &&
    stat.uid === process.getuid() &&
    (stat.mode & 0o077) !== 0
  ) {
    await fs.chmod(dirPath, 0o700);
  }
}

/**
 * Atomically writes a JSON file via temp file, fsync, and rename with mode 0600.
 */
export async function atomicWriteJson(
  filePath: string,
  value: unknown,
): Promise<void> {
  await ensurePrivateDir(path.dirname(filePath));
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await fs.open(tempPath, "wx", 0o600);

  try {
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }

    await fs.rename(tempPath, filePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function readJsonFile<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<
  | { status: "ok"; value: T }
  | { status: "missing" }
  | { status: "corrupt"; error: string }
> {
  let raw: string;

  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return { status: "missing" };
    }

    return {
      status: "corrupt",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    return {
      status: "corrupt",
      error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const parsed = schema.safeParse(parsedJson);

  if (!parsed.success) {
    return {
      status: "corrupt",
      error: parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }

  return { status: "ok", value: parsed.data };
}

export class CowWorkspaceStore {
  readonly cowRoot: string;
  readonly basesDir: string;
  readonly instancesDir: string;
  readonly stagingDir: string;
  readonly locksDir: string;

  constructor(cowRoot: string) {
    this.cowRoot = path.resolve(cowRoot);
    this.basesDir = path.join(this.cowRoot, "bases");
    this.instancesDir = path.join(this.cowRoot, "instances");
    this.stagingDir = path.join(this.cowRoot, "staging");
    this.locksDir = path.join(this.cowRoot, "locks");
  }

  async ensureLayout(): Promise<void> {
    await ensurePrivateDir(this.cowRoot);
    await Promise.all([
      ensurePrivateDir(this.basesDir),
      ensurePrivateDir(this.instancesDir),
      ensurePrivateDir(this.stagingDir),
      ensurePrivateDir(this.locksDir),
    ]);
  }

  repoBasesDir(repoHash: string): string {
    return path.join(this.basesDir, repoHash);
  }

  baseManifestPath(repoHash: string, generation: number): string {
    return path.join(this.repoBasesDir(repoHash), `${generation}.json`);
  }

  baseIndexPath(repoHash: string, generation: number): string {
    return path.join(this.repoBasesDir(repoHash), `${generation}.index`);
  }

  currentBasePointerPath(repoHash: string): string {
    return path.join(this.repoBasesDir(repoHash), "current.json");
  }

  instanceManifestPath(instanceId: string): string {
    return path.join(this.instancesDir, `${instanceId}.json`);
  }

  async withAdvisoryLock<T>(
    lockName: string,
    work: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const safeName = createHash("sha256")
      .update(lockName)
      .digest("hex")
      .slice(0, 32);

    const lockDir = path.join(this.locksDir, `${safeName}.lock`);
    const ownerFile = path.join(lockDir, "owner.json");

    return withProcessLocalQueuedLocks({
      locks: [{ key: `cow-lock:${lockDir}` }],
      signal,
      work: async () => {
        await ensurePrivateDir(this.locksDir);
        const deadline = Date.now() + LOCK_TIMEOUT_MS;

        while (true) {
          signal?.throwIfAborted();

          try {
            await fs.mkdir(lockDir, { mode: 0o700 });
            await atomicWriteJson(ownerFile, {
              pid: process.pid,
              createdAt: Date.now(),
            });
            break;
          } catch (error) {
            if (!isNodeError(error, "EEXIST")) {
              throw error;
            }

            const owner = await readJsonFile(ownerFile, lockOwnerSchema);

            const stale =
              owner.status === "ok"
                ? !isPidAlive(owner.value.pid)
                : Date.now() -
                    (await fs
                      .lstat(lockDir)
                      .then((stat) => stat.mtimeMs)
                      .catch(() => Date.now())) >
                  LOCK_STALE_MS;

            if (stale) {
              await fs
                .rm(lockDir, { recursive: true, force: true })
                .catch(() => undefined);
              continue;
            }

            if (Date.now() >= deadline) {
              throw new Error(
                `Timed out waiting for CoW workspace lock: ${lockName}`,
              );
            }

            await delay(
              LOCK_POLL_MS,
              undefined,
              signal ? { signal } : undefined,
            );
          }
        }

        try {
          return await work();
        } finally {
          await fs
            .rm(lockDir, { recursive: true, force: true })
            .catch(() => undefined);
        }
      },
    });
  }

  async saveBaseManifest(manifest: BaseImageManifest): Promise<void> {
    const validated = baseImageManifestSchema.parse(manifest);
    await atomicWriteJson(
      this.baseManifestPath(validated.repoHash, validated.generation),
      validated,
    );
  }

  async saveCurrentBasePointer(
    repoHash: string,
    pointer: CurrentBasePointer,
  ): Promise<void> {
    const validated = currentBasePointerSchema.parse(pointer);
    await atomicWriteJson(this.currentBasePointerPath(repoHash), validated);
  }

  async readCurrentBasePointer(
    repoHash: string,
  ): Promise<CurrentBasePointer | null> {
    const read = await readJsonFile(
      this.currentBasePointerPath(repoHash),
      currentBasePointerSchema,
    );

    return read.status === "ok" ? read.value : null;
  }

  async readBaseManifest(
    repoHash: string,
    generation: number,
  ): Promise<BaseImageManifest | null> {
    const read = await readJsonFile(
      this.baseManifestPath(repoHash, generation),
      baseImageManifestSchema,
    );

    return read.status === "ok" ? read.value : null;
  }

  async nextBaseGeneration(repoHash: string): Promise<number> {
    const listed = await this.listBases(repoHash);

    const highest = listed.bases.reduce(
      (max, item) => Math.max(max, item.generation),
      0,
    );

    return highest + 1;
  }

  async listBases(repoHash?: string): Promise<{
    bases: BaseImageManifest[];
    corruptManifests: CorruptManifestRecord[];
  }> {
    const bases: BaseImageManifest[] = [];
    const corruptManifests: CorruptManifestRecord[] = [];
    let repoDirs: string[];

    if (repoHash !== undefined) {
      repoDirs = [repoHash];
    } else {
      repoDirs = await fs
        .readdir(this.basesDir, { withFileTypes: true })
        .then((entries) =>
          entries
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name),
        )
        .catch((error: unknown) => {
          if (isNodeError(error, "ENOENT")) return [];
          throw error;
        });
    }

    for (const currentRepoHash of repoDirs) {
      const dir = this.repoBasesDir(currentRepoHash);

      const entries = await fs
        .readdir(dir, { withFileTypes: true })
        .catch((error: unknown) => {
          if (isNodeError(error, "ENOENT")) return [];
          throw error;
        });

      for (const entry of entries) {
        if (!entry.isFile() || !/^\d+\.json$/u.test(entry.name)) continue;
        const manifestPath = path.join(dir, entry.name);
        const read = await readJsonFile(manifestPath, baseImageManifestSchema);

        if (read.status === "ok") {
          bases.push(read.value);
        } else if (read.status === "corrupt") {
          corruptManifests.push({ path: manifestPath, error: read.error });
        }
      }
    }

    bases.sort(
      (a, b) =>
        b.generation - a.generation || a.repoHash.localeCompare(b.repoHash),
    );

    return { bases, corruptManifests };
  }

  async removeBaseManifest(
    repoHash: string,
    generation: number,
  ): Promise<void> {
    await fs.rm(this.baseManifestPath(repoHash, generation), { force: true });
  }

  async saveInstance(instance: CowWorkspaceInstance): Promise<void> {
    const validated = cowWorkspaceInstanceSchema.parse(instance);
    await atomicWriteJson(
      this.instanceManifestPath(validated.instanceId),
      validated,
    );
  }

  async readInstance(instanceId: string): Promise<CowWorkspaceInstance | null> {
    const read = await readJsonFile(
      this.instanceManifestPath(instanceId),
      cowWorkspaceInstanceSchema,
    );

    return read.status === "ok" ? read.value : null;
  }

  async removeInstanceManifest(instanceId: string): Promise<void> {
    await fs.rm(this.instanceManifestPath(instanceId), { force: true });
  }

  async listInstances(): Promise<{
    instances: CowWorkspaceInstance[];
    corruptManifests: CorruptManifestRecord[];
  }> {
    const instances: CowWorkspaceInstance[] = [];
    const corruptManifests: CorruptManifestRecord[] = [];

    const entries = await fs
      .readdir(this.instancesDir, { withFileTypes: true })
      .catch((error: unknown) => {
        if (isNodeError(error, "ENOENT")) return [];
        throw error;
      });

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const manifestPath = path.join(this.instancesDir, entry.name);
      const read = await readJsonFile(manifestPath, cowWorkspaceInstanceSchema);

      if (read.status === "ok") {
        instances.push(read.value);
      } else if (read.status === "corrupt") {
        corruptManifests.push({ path: manifestPath, error: read.error });
      }
    }

    instances.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return { instances, corruptManifests };
  }

  async findBaseById(baseId: string): Promise<BaseImageManifest | null> {
    const { bases } = await this.listBases();

    return bases.find((base) => base.baseId === baseId) ?? null;
  }

  async findInstanceByWorktreePath(
    worktreePath: string,
  ): Promise<CowWorkspaceInstance | null> {
    const normalized = path.resolve(worktreePath);
    const { instances } = await this.listInstances();

    return (
      instances.find(
        (instance) =>
          instance.phase !== "retired" &&
          (path.resolve(instance.worktreePath) === normalized ||
            path.resolve(instance.mountPoint) === normalized),
      ) ?? null
    );
  }
}
