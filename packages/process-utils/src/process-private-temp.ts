import { execFile, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { apfsVolumeId } from "./apfs-volume.js";
import {
  createDirectoryProcessInspectionSession,
  inspectDirectoryProcesses,
  type DirectoryProcessInspectionSession,
} from "./directory-process-inspection.js";
import {
  assertStorageAdmission,
  type StorageAdmission,
} from "./storage-admission.mjs";
import { resolveWorkloadQosLaunch } from "./workload-qos.js";

const execFileAsync = promisify(execFile);

type Origin = "host-worker" | "provider-bridge";

type PhysicalIdentity = {
  dev: number;
  ino: number;
  birthtimeMs: number;
  volumeId?: string;
};

type ProcessOwner = {
  pid: number;
  generation: string;
  startIdentity: string | null;
  bootIdentity: string | null;
};

type Journal = {
  version: 1;
  allocationId: string;
  pluginId: string;
  origin: Origin;
  tempDir: string;
  root: PhysicalIdentity;
  registry: PhysicalIdentity;
  marker: string;
  owner: ProcessOwner | null;
  createdAt: string;
  admission: StorageAdmission | null;
};

export type ProcessPrivateTempInspection = {
  allocationId: string;
  pluginId: string;
  origin: Origin;
  tempDir: string;
  status: "active" | "recoverable" | "held" | "removed";
  reason: string;
  sizeBytes: number | null;
};

type RegistryOptions = { registryDirectory?: string };

export function processPrivateTempRegistryDirectory(): string {
  return join(homedir(), ".omnyo", "process-private-temp");
}

function registryPath(options: RegistryOptions): string {
  const path = resolve(
    options.registryDirectory ?? processPrivateTempRegistryDirectory(),
  );

  if (!existsSync(path)) return path;

  if (lstatSync(path).isSymbolicLink())
    throw new Error("Process temporary registry is a symbolic link");

  return realpathSync(path);
}

const cachedVolumeIds = new Map<number, string | undefined>();

async function readVolumeId(device: string): Promise<string | undefined> {
  const listing = await execFileAsync(
    "/usr/sbin/ioreg",
    ["-r", "-c", "AppleAPFSVolume", "-d", "1", "-w", "0"],
    { encoding: "utf8", timeout: 2_000, maxBuffer: 512 * 1024 },
  ).catch(() => null);

  const id = listing && apfsVolumeId(listing.stdout, device);

  if (id) return id;

  const { stdout } = await execFileAsync(
    "/usr/sbin/diskutil",
    ["info", "-plist", device],
    { encoding: "utf8", timeout: 2_000, maxBuffer: 256 * 1024 },
  );

  return stdout
    .match(/<key>DiskUUID<\/key>\s*<string>([0-9A-Fa-f-]{36})<\/string>/u)?.[1]
    ?.toLowerCase();
}

async function ensureVolumeIdentity(path: string): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;

  let dev: number;

  try {
    dev = lstatSync(path).dev;
  } catch {
    return undefined;
  }

  if (cachedVolumeIds.has(dev)) return cachedVolumeIds.get(dev);

  let volumeId: string | undefined;

  try {
    const device = (
      await execFileAsync("/usr/bin/stat", ["-f", "%Sd", path], {
        encoding: "utf8",
        timeout: 2_000,
      })
    ).stdout.trim();

    if (/^disk\d+s\d+$/u.test(device)) volumeId = await readVolumeId(device);
  } catch {}

  cachedVolumeIds.set(dev, volumeId);

  return volumeId;
}

function identity(path: string): PhysicalIdentity {
  const stat = lstatSync(path);

  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("Process temporary storage directory is not physical");

  if (process.getuid !== undefined && stat.uid !== process.getuid())
    throw new Error(
      "Process temporary storage directory has a different owner",
    );

  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
    throw new Error("Process temporary storage directory is not private");

  if (realpathSync(path) !== path)
    throw new Error(
      "Process temporary storage directory changed physical path",
    );

  const volumeId = cachedVolumeIds.get(stat.dev);

  return {
    dev: stat.dev,
    ino: stat.ino,
    birthtimeMs: stat.birthtimeMs,
    ...(volumeId === undefined ? {} : { volumeId }),
  };
}

function sameIdentity(
  left: PhysicalIdentity,
  right: PhysicalIdentity,
  options?: { allowCrossBootLegacyMatch?: boolean },
): boolean {
  if (left.ino !== right.ino || left.birthtimeMs !== right.birthtimeMs)
    return false;

  if (left.volumeId !== undefined && right.volumeId !== undefined)
    return left.volumeId === right.volumeId;

  if (
    process.platform === "darwin" &&
    right.volumeId === undefined &&
    options?.allowCrossBootLegacyMatch === true
  )
    return true;

  return left.dev === right.dev;
}

function isCrossBootOwner(
  owner: ProcessOwner | null,
  currentBoot: string | null,
): boolean {
  return (
    currentBoot !== null &&
    owner !== null &&
    owner.bootIdentity !== null &&
    currentBoot !== owner.bootIdentity
  );
}

function durableWrite(path: string, value: unknown): void {
  const temporary = `${path}.${randomUUID()}.pending`;
  const fd = openSync(temporary, "wx", 0o600);

  try {
    writeFileSync(fd, JSON.stringify(value));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  renameSync(temporary, path);
  syncDirectory(dirname(path));
}

function syncDirectory(path: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(path, "r");

  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

let cachedBootIdentity: string | null = null;

async function bootIdentity(): Promise<string | null> {
  if (cachedBootIdentity !== null) return cachedBootIdentity;

  try {
    if (process.platform === "linux") {
      const value = readFileSync(
        "/proc/sys/kernel/random/boot_id",
        "utf8",
      ).trim();

      if (value.length > 0) cachedBootIdentity = value;

      return value || null;
    }

    if (process.platform === "darwin") {
      const launch = resolveWorkloadQosLaunch({
        command: "/usr/sbin/sysctl",
        args: ["-n", "kern.boottime"],
      });

      const output = (
        await execFileAsync(launch.command, launch.args, {
          encoding: "utf8",
          timeout: 2_000,
        })
      ).stdout;

      const match = output.match(
        /\{\s*sec\s*=\s*(\d+),\s*usec\s*=\s*(\d+)\s*\}/u,
      );

      if (match !== null) {
        const value = `${match[1]}:${match[2]}`;
        cachedBootIdentity = value;

        return value;
      }

      return null;
    }
  } catch {}

  return null;
}

async function startIdentity(pid: number): Promise<string | null> {
  try {
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");

      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19] ?? null;
    }

    if (process.platform === "darwin") {
      const launch = resolveWorkloadQosLaunch({
        command: "/bin/ps",
        args: ["-p", String(pid), "-o", "lstart="],
      });

      return (
        (
          await execFileAsync(launch.command, launch.args, {
            encoding: "utf8",
            timeout: 2_000,
          })
        ).stdout.trim() || null
      );
    }
  } catch {}

  return null;
}

async function processOwner(pid: number): Promise<ProcessOwner> {
  const [start, boot] = await Promise.all([startIdentity(pid), bootIdentity()]);

  return {
    pid,
    generation: randomUUID(),
    startIdentity: start,
    bootIdentity: boot,
  };
}

async function ownerState(
  owner: ProcessOwner | null,
): Promise<"active" | "stopped" | "unknown"> {
  if (
    owner === null ||
    owner.startIdentity === null ||
    owner.bootIdentity === null ||
    process.platform === "win32"
  )
    return "unknown";
  const currentBoot = await bootIdentity();

  if (currentBoot === null) return "unknown";

  if (currentBoot !== owner.bootIdentity) return "stopped";

  try {
    process.kill(owner.pid, 0);

    return (await startIdentity(owner.pid)) === owner.startIdentity
      ? "active"
      : "unknown";
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH"
      ? "stopped"
      : "unknown";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isIdentity(value: unknown): value is PhysicalIdentity {
  return (
    isRecord(value) &&
    typeof value.dev === "number" &&
    Number.isFinite(value.dev) &&
    typeof value.ino === "number" &&
    Number.isFinite(value.ino) &&
    typeof value.birthtimeMs === "number" &&
    Number.isFinite(value.birthtimeMs) &&
    (value.volumeId === undefined || typeof value.volumeId === "string")
  );
}

function isOwner(value: unknown): value is ProcessOwner {
  return (
    isRecord(value) &&
    typeof value.pid === "number" &&
    Number.isSafeInteger(value.pid) &&
    value.pid > 0 &&
    typeof value.generation === "string" &&
    value.generation.length > 0 &&
    (value.startIdentity === null || typeof value.startIdentity === "string") &&
    (value.bootIdentity === null || typeof value.bootIdentity === "string")
  );
}

function readAdmission(value: unknown): StorageAdmission | null {
  if (value === undefined) return null;

  if (
    !isRecord(value) ||
    typeof value.directory !== "string" ||
    !isAbsolute(value.directory) ||
    typeof value.filesystemDirectory !== "string" ||
    !isAbsolute(value.filesystemDirectory) ||
    typeof value.availableBytes !== "number" ||
    !Number.isSafeInteger(value.availableBytes) ||
    value.availableBytes < 0 ||
    typeof value.requiredBytes !== "number" ||
    !Number.isSafeInteger(value.requiredBytes) ||
    value.requiredBytes <= 0 ||
    typeof value.expectedBytes !== "number" ||
    !Number.isSafeInteger(value.expectedBytes) ||
    value.expectedBytes <= 0 ||
    typeof value.minimumFreeBytes !== "number" ||
    !Number.isSafeInteger(value.minimumFreeBytes) ||
    value.minimumFreeBytes < 0 ||
    value.expectedBytes + value.minimumFreeBytes !== value.requiredBytes
  )
    throw new Error("Invalid process temporary storage admission");

  return {
    directory: value.directory,
    filesystemDirectory: value.filesystemDirectory,
    availableBytes: value.availableBytes,
    requiredBytes: value.requiredBytes,
    expectedBytes: value.expectedBytes,
    minimumFreeBytes: value.minimumFreeBytes,
  };
}

function readJournal(path: string): Journal {
  const stat = lstatSync(path);

  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.size > 16_384 ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0) ||
    (process.getuid !== undefined && stat.uid !== process.getuid())
  )
    throw new Error("Invalid process temporary storage journal");
  const value: unknown = JSON.parse(readFileSync(path, "utf8"));

  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.allocationId !== "string" ||
    !/^[0-9a-f-]{36}$/u.test(value.allocationId) ||
    typeof value.pluginId !== "string" ||
    (value.origin !== "host-worker" && value.origin !== "provider-bridge") ||
    typeof value.tempDir !== "string" ||
    !isAbsolute(value.tempDir) ||
    !isIdentity(value.root) ||
    !isIdentity(value.registry) ||
    typeof value.marker !== "string" ||
    (value.owner !== null && !isOwner(value.owner)) ||
    typeof value.createdAt !== "string"
  )
    throw new Error("Invalid process temporary storage journal");

  return {
    version: 1,
    allocationId: value.allocationId,
    pluginId: value.pluginId,
    origin: value.origin,
    tempDir: value.tempDir,
    root: value.root,
    registry: value.registry,
    marker: value.marker,
    owner: value.owner,
    createdAt: value.createdAt,
    admission: readAdmission(value.admission),
  };
}

function validate(
  journal: Journal,
  registry: string,
  options?: { allowCrossBootLegacyMatch?: boolean },
): number {
  const currentRoot = identity(journal.tempDir);

  if (
    !sameIdentity(identity(registry), journal.registry, options) ||
    !sameIdentity(currentRoot, journal.root, options)
  )
    throw new Error("Process temporary storage physical identity changed");
  const markerPath = join(journal.tempDir, ".omnyo-process-private.json");
  const markerStat = lstatSync(markerPath);

  if (
    !markerStat.isFile() ||
    markerStat.isSymbolicLink() ||
    markerStat.nlink !== 1 ||
    markerStat.size > 16_384 ||
    (process.platform !== "win32" && (markerStat.mode & 0o077) !== 0) ||
    (process.getuid !== undefined && markerStat.uid !== process.getuid()) ||
    readFileSync(markerPath, "utf8") !== journal.marker
  )
    throw new Error("Process temporary storage allocation marker changed");

  return currentRoot.dev;
}

function inspection(
  journal: Journal,
  status: ProcessPrivateTempInspection["status"],
  reason: string,
): ProcessPrivateTempInspection {
  return {
    allocationId: journal.allocationId,
    pluginId: journal.pluginId,
    origin: journal.origin,
    tempDir: journal.tempDir,
    status,
    reason,
    sizeBytes: null,
  };
}

function closeout(
  journal: Journal,
  registry: string,
  reason: string,
  sizeBytes: number | null = null,
  remove: ((rootDevice: number) => void) | null = null,
  options?: { allowCrossBootLegacyMatch?: boolean },
): ProcessPrivateTempInspection {
  validate(journal, registry, options);
  identity(join(registry, "closed"));
  const path = join(registry, `${journal.allocationId}.json`);
  const removingPath = join(registry, `${journal.allocationId}.removing`);
  renameSync(path, removingPath);
  syncDirectory(registry);
  const rootDevice = validate(journal, registry, options);

  if (remove === null)
    rmSync(journal.tempDir, { recursive: true, force: false });
  else remove(rootDevice);
  const result = { ...inspection(journal, "removed", reason), sizeBytes };
  durableWrite(join(registry, "closed", `${journal.allocationId}.json`), {
    ...journal,
    result,
    closedAt: new Date().toISOString(),
  });
  rmSync(removingPath);
  syncDirectory(registry);

  return result;
}

export async function createPluginProcessTempAllocation(
  args: {
    pluginId: string;
    prefix: string;
    origin: Origin;
    owner: "self" | "child";
  } & RegistryOptions,
): Promise<{
  tempDir: string;
  allocationId: string;
  attachChild: (child: ChildProcess) => Promise<void>;
  closeUnstarted: () => void;
  close: () => Promise<void>;
}> {
  if (!args.pluginId || !args.prefix || basename(args.prefix) !== args.prefix)
    throw new Error("Invalid process temporary allocation name");

  const admission = await assertStorageAdmission({
    directory: realpathSync(tmpdir()),
    expectedBytes: 16 * 1024 ** 2,
    minimumFreeBytes: 48 * 1024 ** 2,
  });

  let registry = registryPath(args);
  mkdirSync(registry, { recursive: true, mode: 0o700 });
  registry = registryPath(args);

  const [owner] = await Promise.all([
    args.owner === "self" ? processOwner(process.pid) : null,
    ensureVolumeIdentity(registry),
  ]);

  const registryIdentity = identity(registry);
  mkdirSync(join(registry, "closed"), { mode: 0o700, recursive: true });
  identity(join(registry, "closed"));

  const tempDir = realpathSync(
    mkdtempSync(
      join(tmpdir(), `${args.prefix}-${encodeURIComponent(args.pluginId)}-`),
    ),
  );

  await ensureVolumeIdentity(tempDir);
  const allocationId = randomUUID();
  const root = identity(tempDir);
  const marker = JSON.stringify({ allocationId, root, nonce: randomUUID() });

  const markerFd = openSync(
    join(tempDir, ".omnyo-process-private.json"),
    "wx",
    0o600,
  );

  try {
    writeFileSync(markerFd, marker);
    fsyncSync(markerFd);
  } finally {
    closeSync(markerFd);
  }

  syncDirectory(tempDir);

  let journal: Journal = {
    version: 1,
    allocationId,
    pluginId: args.pluginId,
    origin: args.origin,
    tempDir,
    root,
    registry: registryIdentity,
    marker,
    owner,
    createdAt: new Date().toISOString(),
    admission,
  };

  const path = join(registry, `${allocationId}.json`);
  durableWrite(path, journal);
  let attached = args.owner === "self";
  let closed = false;
  let closing: Promise<void> | null = null;

  const close = (
    remove: ((rootDevice: number) => void) | null = null,
    sizeBytes: number | null = null,
  ) => {
    if (closed) return;
    closeout(journal, registry, "producer-exit", sizeBytes, remove);
    closed = true;
  };

  const closeAfterConsumers = (): Promise<void> => {
    if (closed) return Promise.resolve();

    if (closing !== null) return closing;

    closing = (async () => {
      await Promise.all([
        ensureVolumeIdentity(registry),
        ensureVolumeIdentity(journal.tempDir),
      ]);
      const rootDevice = validate(journal, registry);
      const consumers = await inspectDirectoryProcesses(journal.tempDir);

      if (consumers.kind !== "idle")
        throw new Error(
          `Process temporary closeout held by a current or unknown consumer: ${consumers.message}`,
        );
      const deadline = Date.now() + 5_000;

      const sizeBytes = measurePrivateTemp(
        journal.tempDir,
        rootDevice,
        deadline,
      );

      close(
        (verifiedDevice) =>
          removePrivateTempTree(journal.tempDir, verifiedDevice, deadline),
        sizeBytes,
      );
    })().finally(() => {
      closing = null;
    });

    return closing;
  };

  if (args.owner === "self")
    process.once("beforeExit", () => {
      void closeAfterConsumers().catch((error: unknown) => {
        process.stderr.write(
          `Process temporary closeout held: ${error instanceof Error ? error.message : "unknown failure"}\n`,
        );
      });
    });

  return {
    tempDir,
    allocationId,
    async attachChild(child) {
      if (attached || closed)
        throw new Error("Process temporary allocation already has an owner");
      attached = true;

      const stopped = new Promise<void>((resolve, reject) =>
        child.once("close", () => {
          void closeAfterConsumers().then(resolve, reject);
        }),
      );

      await Promise.all([
        (async () => {
          const owner =
            child.pid === undefined ? null : await processOwner(child.pid);

          if (!closed) {
            journal = { ...journal, owner };
            durableWrite(path, journal);
          }
        })(),
        stopped,
      ]);
    },
    closeUnstarted() {
      if (attached)
        throw new Error("Process temporary allocation already has a consumer");
      close();
    },
    close() {
      return closeAfterConsumers();
    },
  };
}

function isMissingPathError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function closeoutAbsentTempDir(
  journal: Journal,
  registry: string,
  reason: string,
  options?: { allowCrossBootLegacyMatch?: boolean },
): ProcessPrivateTempInspection {
  if (!sameIdentity(identity(registry), journal.registry, options))
    throw new Error("Process temporary storage physical identity changed");
  identity(join(registry, "closed"));
  const path = join(registry, `${journal.allocationId}.json`);
  const removingPath = join(registry, `${journal.allocationId}.removing`);
  renameSync(path, removingPath);
  syncDirectory(registry);

  try {
    lstatSync(journal.tempDir);
    renameSync(removingPath, path);
    syncDirectory(registry);

    return inspection(journal, "held", "process-temporary-payload-changed");
  } catch (error) {
    if (!isMissingPathError(error)) {
      renameSync(removingPath, path);
      syncDirectory(registry);
      throw error;
    }
  }

  const result = { ...inspection(journal, "removed", reason), sizeBytes: 0 };
  durableWrite(join(registry, "closed", `${journal.allocationId}.json`), {
    ...journal,
    result,
    closedAt: new Date().toISOString(),
  });
  rmSync(removingPath);
  syncDirectory(registry);

  return result;
}

export async function inspectProcessPrivateTemps(
  options: RegistryOptions & {
    budgetSeconds?: number;
    maxRecoverable?: number;
    maxAbsentRecoverable?: number;
  } = {},
): Promise<ProcessPrivateTempInspection[]> {
  const budgetSeconds = options.budgetSeconds ?? 30;

  if (
    !Number.isFinite(budgetSeconds) ||
    budgetSeconds <= 0 ||
    budgetSeconds > 60
  )
    throw new Error("Invalid process temporary inspection budget");
  const maxRecoverable = options.maxRecoverable;
  const maxAbsentRecoverable = options.maxAbsentRecoverable;
  const separateAbsent = maxAbsentRecoverable !== undefined;

  if (
    maxRecoverable !== undefined &&
    (!Number.isSafeInteger(maxRecoverable) || maxRecoverable < 0)
  )
    throw new Error("Invalid process temporary inspection recovery limit");

  if (
    maxAbsentRecoverable !== undefined &&
    (!Number.isSafeInteger(maxAbsentRecoverable) || maxAbsentRecoverable < 0)
  )
    throw new Error(
      "Invalid process temporary absent inspection recovery limit",
    );
  const deadline = Date.now() + budgetSeconds * 1_000;
  const registry = registryPath(options);

  if (!existsSync(registry)) return [];
  await ensureVolumeIdentity(registry);
  identity(registry);
  const currentBoot = await bootIdentity();
  const results: ProcessPrivateTempInspection[] = [];
  const inspectSession = createDirectoryProcessInspectionSession();
  let recoverableCount = 0;
  let absentRecoverableCount = 0;

  for (const file of readdirSync(registry)
    .filter((name) => /^[0-9a-f-]{36}\.(?:json|removing)$/u.test(name))
    .sort()) {
    if (separateAbsent) {
      if (
        (maxRecoverable === undefined || recoverableCount >= maxRecoverable) &&
        absentRecoverableCount >= maxAbsentRecoverable
      )
        break;
    } else if (
      maxRecoverable !== undefined &&
      recoverableCount >= maxRecoverable
    ) {
      break;
    }

    let journal: Journal;

    try {
      journal = readJournal(join(registry, file));
    } catch (error) {
      if (isMissingPathError(error)) continue;
      throw error;
    }

    if (
      file !== `${journal.allocationId}.json` &&
      file !== `${journal.allocationId}.removing`
    )
      throw new Error("Process temporary journal identity changed");

    if (file.endsWith(".removing")) {
      results.push(inspection(journal, "held", "closeout-outcome-unknown"));
      continue;
    }

    const crossBoot = isCrossBootOwner(journal.owner, currentBoot);
    const identityOptions = { allowCrossBootLegacyMatch: crossBoot };

    try {
      if (!sameIdentity(identity(registry), journal.registry, identityOptions))
        throw new Error("Process temporary storage physical identity changed");

      let tempAbsent = false;

      try {
        lstatSync(journal.tempDir);
      } catch (error) {
        if (isMissingPathError(error)) tempAbsent = true;
        else throw error;
      }

      if (separateAbsent) {
        if (tempAbsent && absentRecoverableCount >= maxAbsentRecoverable)
          continue;

        if (
          !tempAbsent &&
          maxRecoverable !== undefined &&
          recoverableCount >= maxRecoverable
        )
          continue;
      }

      if (!tempAbsent) {
        await ensureVolumeIdentity(journal.tempDir);
        validate(journal, registry, identityOptions);
      }

      if (Date.now() >= deadline) {
        results.push(
          inspection(
            journal,
            "held",
            "process-temporary-time-budget-exhausted",
          ),
        );
        break;
      }

      const state = await ownerState(journal.owner);

      if (tempAbsent) {
        if (state === "stopped") {
          if (separateAbsent) absentRecoverableCount += 1;
          else recoverableCount += 1;
          results.push({
            ...inspection(
              journal,
              "recoverable",
              "temp-directory-already-absent",
            ),
            sizeBytes: 0,
          });
        } else {
          results.push(
            inspection(
              journal,
              state === "active" ? "active" : "held",
              state === "active"
                ? "recorded-generation-active"
                : "process-identity-unknown",
            ),
          );
        }

        continue;
      }

      if (state === "stopped") {
        const consumers = await inspectPrivateTempConsumers(
          journal.tempDir,
          deadline,
          inspectSession,
        );

        if (consumers !== null) {
          results.push(inspection(journal, "held", consumers));
          continue;
        }
      }

      if (state === "stopped") recoverableCount += 1;
      results.push(
        inspection(
          journal,
          state === "stopped"
            ? "recoverable"
            : state === "active"
              ? "active"
              : "held",
          state === "stopped"
            ? "recorded-generation-stopped"
            : state === "active"
              ? "recorded-generation-active"
              : "process-identity-unknown",
        ),
      );
    } catch (error) {
      results.push(
        inspection(
          journal,
          "held",
          error instanceof Error ? error.message : "inspection-failed",
        ),
      );
    }
  }

  return results;
}

async function inspectPrivateTempConsumers(
  directory: string,
  deadline: number,
  session?: DirectoryProcessInspectionSession,
): Promise<string | null> {
  const remaining = deadline - Date.now();

  if (remaining <= 0) return "process-temporary-time-budget-exhausted";

  const result = await inspectDirectoryProcesses(
    directory,
    AbortSignal.timeout(Math.max(1, Math.min(5_000, remaining))),
    session === undefined ? undefined : { session },
  );

  return result.kind === "idle" ? null : result.message;
}

function measurePrivateTemp(
  directory: string,
  rootDevice: number,
  deadline: number,
): number {
  const pending = [directory];
  let bytes = 0;

  while (pending.length > 0) {
    if (Date.now() >= deadline)
      throw new Error("process-temporary-time-budget-exhausted");
    const path = pending.pop();

    if (path === undefined) break;
    const stat = lstatSync(path);

    if (stat.isSymbolicLink()) continue;

    if (stat.dev !== rootDevice)
      throw new Error("process-temporary-device-boundary-changed");

    if (stat.isDirectory()) {
      for (const entry of readdirSync(path)) pending.push(join(path, entry));
    } else if (stat.isFile()) bytes += stat.size;
    else throw new Error("process-temporary-special-file-held");
  }

  return bytes;
}

function removePrivateTempTree(
  path: string,
  rootDevice: number,
  deadline: number,
): void {
  if (Date.now() >= deadline)
    throw new Error("process-temporary-time-budget-exhausted");
  const stat = lstatSync(path);

  if (stat.isSymbolicLink()) {
    unlinkSync(path);

    return;
  }

  if (stat.dev !== rootDevice)
    throw new Error("process-temporary-device-boundary-changed");

  if (stat.isDirectory()) {
    for (const entry of readdirSync(path))
      removePrivateTempTree(join(path, entry), rootDevice, deadline);

    if (lstatSync(path).dev !== rootDevice)
      throw new Error("process-temporary-device-boundary-changed");
    rmdirSync(path);
  } else if (stat.isFile()) unlinkSync(path);
  else throw new Error("process-temporary-special-file-held");
}

export function pruneClosedProcessPrivateTempReceipts(
  options: RegistryOptions & {
    maxAgeMs?: number;
    limit?: number;
    now?: number;
  } = {},
): number {
  const maxAgeMs = options.maxAgeMs ?? 7 * 86_400_000;
  const limit = options.limit ?? 1_000;
  const cutoff = (options.now ?? Date.now()) - maxAgeMs;

  if (
    !Number.isFinite(maxAgeMs) ||
    maxAgeMs < 0 ||
    !Number.isSafeInteger(limit) ||
    limit <= 0
  )
    return 0;

  const registry = registryPath(options);
  const closedDir = join(registry, "closed");

  if (!existsSync(closedDir)) return 0;
  identity(registry);
  identity(closedDir);

  let pruned = 0;

  for (const name of readdirSync(closedDir)) {
    if (pruned >= limit) break;

    if (!/^[0-9a-f-]{36}\.json$/u.test(name)) continue;
    const file = join(closedDir, name);

    try {
      const stat = lstatSync(file);

      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        (process.getuid !== undefined && stat.uid !== process.getuid()) ||
        (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
      )
        continue;

      if (stat.mtimeMs >= cutoff) continue;
      unlinkSync(file);
      pruned += 1;
    } catch (error) {
      if (!isMissingPathError(error)) continue;
    }
  }

  if (pruned > 0) syncDirectory(closedDir);

  return pruned;
}

export async function recoverProcessPrivateTemps(
  options: RegistryOptions & {
    limit?: number;
    maxBytes?: number;
    budgetSeconds?: number;
    maxAbsentCloseouts?: number;
  } = {},
): Promise<ProcessPrivateTempInspection[]> {
  const registry = registryPath(options);
  const limit = options.limit ?? 100;

  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 1_000)
    throw new Error("Invalid process temporary recovery limit");
  const maxBytes = options.maxBytes ?? Number.MAX_SAFE_INTEGER;
  const budgetSeconds = options.budgetSeconds ?? 30;

  const maxAbsentCloseouts =
    options.maxAbsentCloseouts ?? (limit > 0 ? 500 : 0);

  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 0 ||
    !Number.isSafeInteger(maxAbsentCloseouts) ||
    maxAbsentCloseouts < 0 ||
    maxAbsentCloseouts > 5_000 ||
    !Number.isFinite(budgetSeconds) ||
    budgetSeconds <= 0 ||
    budgetSeconds > 60
  )
    throw new Error("Invalid process temporary recovery budget");
  const deadline = Date.now() + budgetSeconds * 1_000;

  const results = await inspectProcessPrivateTemps({
    ...options,
    budgetSeconds: limit === 0 ? budgetSeconds : budgetSeconds / 2,
    maxRecoverable: limit > 0 ? limit : undefined,
    ...(limit > 0 ? { maxAbsentRecoverable: maxAbsentCloseouts } : {}),
  });

  const currentBoot = await bootIdentity();
  const recoverySession = createDirectoryProcessInspectionSession();
  let recovered = 0;
  let absentClosed = 0;
  let removedBytes = 0;

  const output: ProcessPrivateTempInspection[] = [];

  for (const result of results) {
    const isAbsent = result.reason === "temp-directory-already-absent";

    if (
      result.status !== "recoverable" ||
      (isAbsent ? absentClosed >= maxAbsentCloseouts : recovered >= limit)
    ) {
      output.push(result);
      continue;
    }

    try {
      const journal = readJournal(
        join(registry, `${result.allocationId}.json`),
      );

      if ((await ownerState(journal.owner)) !== "stopped") {
        output.push(inspection(journal, "held", "process-identity-changed"));
        continue;
      }

      const identityOptions = {
        allowCrossBootLegacyMatch: isCrossBootOwner(journal.owner, currentBoot),
      };

      await ensureVolumeIdentity(registry);

      if (isAbsent) {
        const closed = closeoutAbsentTempDir(
          journal,
          registry,
          "temp-directory-already-absent",
          identityOptions,
        );

        if (closed.status === "removed") absentClosed += 1;
        output.push(closed);
        continue;
      }

      await ensureVolumeIdentity(journal.tempDir);
      const rootDevice = validate(journal, registry, identityOptions);

      const sizeBytes = measurePrivateTemp(
        journal.tempDir,
        rootDevice,
        deadline,
      );

      if (sizeBytes > maxBytes - removedBytes) {
        output.push({
          ...inspection(
            journal,
            "held",
            "process-temporary-byte-budget-exhausted",
          ),
          sizeBytes,
        });
        continue;
      }

      if (Date.now() >= deadline) {
        output.push(
          inspection(
            journal,
            "held",
            "process-temporary-time-budget-exhausted",
          ),
        );
        continue;
      }

      const consumers = await inspectPrivateTempConsumers(
        journal.tempDir,
        deadline,
        recoverySession,
      );

      if (consumers !== null) {
        output.push(inspection(journal, "held", consumers));
        continue;
      }

      if ((await ownerState(journal.owner)) !== "stopped") {
        output.push(inspection(journal, "held", "process-identity-changed"));
        continue;
      }

      const verifiedRootDevice = validate(journal, registry, identityOptions);

      if (
        measurePrivateTemp(journal.tempDir, verifiedRootDevice, deadline) !==
        sizeBytes
      ) {
        output.push(
          inspection(journal, "held", "process-temporary-payload-changed"),
        );
        continue;
      }

      const closed = closeout(
        journal,
        registry,
        "stopped-generation-recovery",
        sizeBytes,
        (finalRootDevice) =>
          removePrivateTempTree(journal.tempDir, finalRootDevice, deadline),
        identityOptions,
      );

      recovered += 1;
      removedBytes += sizeBytes;

      output.push(closed);
    } catch (error) {
      output.push({
        ...result,
        status: "held",
        reason: error instanceof Error ? error.message : "recovery-failed",
      });
    }
  }

  if (limit > 0 && Date.now() < deadline) {
    try {
      pruneClosedProcessPrivateTempReceipts({
        registryDirectory: registry,
      });
    } catch {}
  }

  return output;
}
