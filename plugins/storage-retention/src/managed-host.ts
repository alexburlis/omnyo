import fs from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { needsRecovery } from "./managed-recovery-preview.js";
import { completeProof } from "./managed-assessment.js";
import { outputInventory } from "./managed-output-inventory.js";
import { z } from "zod";
import {
  checkWorkloadStorage,
  finishReservation,
  reserveStorage,
} from "omnyo-environment-provider-host/storage-pressure";
import { experimental_assertStorageAdmission as assertStorageAdmission } from "@omnyo/plugin-sdk/host";
import {
  MANAGED_HOLDING_MS,
  managedGrantSchema,
  managedReceiptPreviewSchema,
  continuitySchema,
  managedHoldSchema,
  managedHostAllocateSchema,
  managedHostDecisionSchema,
  managedHostTransitionSchema,
  managedSnapshotSchema,
  managedIdSchema,
  managedThreadIdSchema,
  managedProjectIdSchema,
  managedHostIdSchema,
  managedDispositionSchema,
  managedStorageSchema,
  managedCloseoutSchema,
  outputVerificationSchema,
  revocationSchema,
  type ManagedAllocation,
  type ManagedEvidence,
  type ManagedHostAllocate,
  type ManagedHostDecision,
  type ManagedHostTransition,
  type ManagedInventoryError,
} from "./managed-contract.js";
import {
  inspectManagedProcesses,
  type ManagedProcessInspector,
} from "./managed-process-inspection.js";

import {
  managedMountInspection,
  type ManagedMountInspection,
} from "./managed-mount-inspection.js";
import { atomicWrite as atomicWriteFile, syncDirectory } from "./fs-atomic.js";

const identitySchema = z
  .object({ dev: z.string(), ino: z.string(), volumeId: z.string().optional() })
  .strict();

const execFileAsync = promisify(execFile);

async function nativeVolumeIdentity(target: string): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  const options = { timeout: 10_000, maxBuffer: 256 * 1024 };

  const device = (
    await execFileAsync("/usr/bin/stat", ["-f", "%Sd", target], options)
  ).stdout.trim();

  if (!/^disk\d+s\d+$/.test(device))
    throw new Error("The volume device could not be identified.");

  const { stdout } = await execFileAsync(
    "/usr/sbin/diskutil",
    ["info", "-plist", device],
    options,
  );

  const match = stdout.match(
    /<key>DiskUUID<\/key>\s*<string>([0-9A-Fa-f-]{36})<\/string>/,
  );

  if (!match?.[1]) throw new Error("The volume UUID could not be identified.");

  return z.uuid().parse(match[1].toLowerCase());
}

const entrySchema = z
  .object({
    relative: z.string(),
    kind: z.enum(["directory", "file", "symlink"]),
    dev: z.string(),
    ino: z.string(),
    mode: z.string(),
    nlink: z.string(),
    size: z.string(),
    mtimeNs: z.string(),
    ctimeNs: z.string(),
    link: z.string().nullable(),
  })
  .strict();

const compactCaptureSchema = z
  .object({
    snapshot: managedSnapshotSchema,
    deviceDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    renamedDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    remountedRenamedDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();

const legacyCaptureSchema = z
  .object({ snapshot: managedSnapshotSchema, entries: z.array(entrySchema) })
  .strict();

const storedCaptureSchema = z.union([
  compactCaptureSchema,
  legacyCaptureSchema,
]);

const authoritySchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("granted"),
      grant: managedGrantSchema,
      reviewedAt: z.number().nullable(),
    })
    .strict(),
  z.object({ kind: z.literal("revoked") }).strict(),
]);

const phaseSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.enum(["allocated", "kept"]),
      capture: storedCaptureSchema.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("proposed"),
      capture: storedCaptureSchema,
      grant: managedGrantSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("approved"),
      capture: storedCaptureSchema,
      authority: authoritySchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("quarantine-intent"),
      capture: storedCaptureSchema,
      authority: authoritySchema,
      intentAt: z.number(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("quarantined"),
      capture: storedCaptureSchema,
      authority: authoritySchema,
      quarantinedAt: z.number(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("restore-intent"),
      capture: storedCaptureSchema,
      quarantinedAt: z.number(),
      intentAt: z.number(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("purge-intent"),
      capture: storedCaptureSchema,
      authority: authoritySchema,
      quarantinedAt: z.number(),
      intentAt: z.number(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("removed"),
      removedLogicalBytes: z.number(),
      removedAt: z.number(),
    })
    .strict(),
]);

const manifestSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    id: managedIdSchema,
    hostId: managedHostIdSchema,
    ownerThreadId: managedThreadIdSchema,
    projectId: managedProjectIdSchema.nullable(),
    requestKey: z.string(),
    purpose: z.string(),
    disposition: managedDispositionSchema,
    storage: managedStorageSchema.nullable().default(null),
    closeout: managedCloseoutSchema.nullable().default(null),
    keeperDigest: z.string().optional(),
    outputVerification: outputVerificationSchema.optional(),
    revocation: revocationSchema.optional(),
    suspension: z
      .object({
        grant: managedGrantSchema,
        binding: z.string().regex(/^[0-9a-f]{64}$/),
        revision: z.number().int().positive(),
      })
      .strict()
      .optional(),
    createdAt: z.number(),
    revision: z.number().int().positive(),
    payloadIdentity: identitySchema,
    containerIdentity: identitySchema,
    ownerIdentity: identitySchema,
    phase: phaseSchema,
    reason: z.string().nullable(),
    hold: managedHoldSchema.nullable(),
    consumers: z.array(
      z
        .object({
          threadId: managedThreadIdSchema,
          releasedAt: z.number().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

const installationSchema = z
  .object({
    version: z.literal(1),
    id: managedIdSchema,
    anchors: z.array(
      z.object({ path: z.string(), identity: identitySchema }).strict(),
    ),
  })
  .strict();

type Manifest = z.infer<typeof manifestSchema>;

type ContainerIdentity = Pick<
  Manifest,
  "id" | "ownerThreadId" | "ownerIdentity" | "containerIdentity"
>;

type InventoryRecord = {
  identity: string | null;
  digest: string;
  parents: ContainerIdentity;
  allocation: ManagedAllocation;
};

type CompactCapture = z.infer<typeof compactCaptureSchema>;

type Capture = {
  snapshot: z.infer<typeof managedSnapshotSchema>;
  deviceDigest?: string;
  renamedDigest?: string;
  remountedRenamedDigest?: string;
  entries: Entry[];
};

type Entry = z.infer<typeof entrySchema>;

type CopyChecks = Map<
  string,
  { target: string; expected: Entry; marker: string | undefined }[]
>;

type KeeperScan = {
  started: number;
  entriesLeft: number;
  bytesLeft: number;
  hashes: string[];
};

type Identity = z.infer<typeof identitySchema>;

type Installation = z.infer<typeof installationSchema>;

type Exact = { id: string; revision: number; snapshotDigest: string | null };

export const DEFAULT_MAX_ENTRIES = 1_048_576;

export const DEFAULT_KEEPER_MAX_ENTRIES = 20_000;

export const DEFAULT_KEEPER_SCAN_MS = 2_000;

export const DEFAULT_ALLOCATION_STALL_MS = 15_000;

export const DEFAULT_ALLOCATION_MAX_SCAN_MS = 180_000;

const SCAN_MS_PER_ENTRY = 2;

export type ManagedHostOptions = {
  dataDir: string;
  homeDirectory?: string;
  inspectProcesses?: ManagedProcessInspector;
  mountInspection?: ManagedMountInspection;
  now?: () => number;
  maxEntries?: number;
  maxScanMs?: number;
  volumeIdentity?: (target: string) => Promise<string | null>;
  fault?: (
    stage:
      | "after-allocation-payload"
      | "after-intent"
      | "after-rename"
      | "before-unlink"
      | "after-unlink",
    id: string,
  ) => Promise<void> | void;
};

class Held extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

async function statOrNull(target: string) {
  try {
    return await fs.lstat(target, { bigint: true });
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
}

function identity(stats: BigIntStats): Identity {
  return { dev: String(stats.dev), ino: String(stats.ino) };
}

function sameIdentity(left: Identity, right: Identity) {
  return (
    left.ino === right.ino &&
    (right.volumeId !== undefined
      ? left.volumeId === right.volumeId
      : left.dev === right.dev)
  );
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function sameEntry(
  left: Entry,
  right: Entry,
  options?: {
    ignoreCtime?: boolean;
    directoryPurge?: boolean;
    unlinkedAlias?: boolean;
  },
) {
  if (
    left.relative !== right.relative ||
    left.kind !== right.kind ||
    left.dev !== right.dev ||
    left.ino !== right.ino ||
    left.mode !== right.mode ||
    left.link !== right.link
  )
    return false;

  if (options?.directoryPurge && left.kind === "directory") return true;

  if (
    left.size !== right.size ||
    left.mtimeNs !== right.mtimeNs ||
    (!options?.unlinkedAlias &&
      (left.nlink !== right.nlink ||
        (!options?.ignoreCtime && left.ctimeNs !== right.ctimeNs)))
  )
    return false;

  return true;
}

export function summarizeEntries(
  entries: Entry[],
  logicalBytes: number,
  capturedAt: number,
  expectedDigest?: string,
  allocatedBytes?: number,
): CompactCapture {
  const root = entries[0];
  const rootDev = root?.dev;
  const actualHash = createHash("sha256").update("[");

  const renamedHash =
    root !== undefined ? createHash("sha256").update("[") : null;

  const deviceHash =
    root !== undefined ? createHash("sha256").update("[") : null;

  const remountedRenamedHash =
    root !== undefined ? createHash("sha256").update("[") : null;

  let allSameDevice = rootDev !== undefined;

  for (let index = 0; index < entries.length; index++) {
    const item = entries[index]!;
    const separator = index === 0 ? "" : ",";
    const serialized = JSON.stringify(item);
    actualHash.update(separator).update(serialized);

    if (renamedHash !== null)
      renamedHash
        .update(separator)
        .update(
          index === 0 ? JSON.stringify({ ...item, ctimeNs: "0" }) : serialized,
        );

    if (allSameDevice && item.dev !== rootDev) allSameDevice = false;

    if (allSameDevice && deviceHash !== null && remountedRenamedHash !== null) {
      const zeroDev = JSON.stringify({ ...item, dev: "0" });
      deviceHash.update(separator).update(zeroDev);
      remountedRenamedHash
        .update(separator)
        .update(
          index === 0
            ? JSON.stringify({ ...item, dev: "0", ctimeNs: "0" })
            : zeroDev,
        );
    }
  }

  actualHash.update("]");
  const actualDigest = actualHash.digest("hex");

  const digestMatches =
    expectedDigest === undefined || actualDigest === expectedDigest;

  const singleDevice = digestMatches && allSameDevice;

  const renamedDigest =
    digestMatches && renamedHash !== null
      ? renamedHash.update("]").digest("hex")
      : undefined;

  const deviceDigest =
    singleDevice && deviceHash !== null
      ? deviceHash.update("]").digest("hex")
      : undefined;

  const remountedRenamedDigest =
    singleDevice && remountedRenamedHash !== null
      ? remountedRenamedHash.update("]").digest("hex")
      : undefined;

  return {
    snapshot: {
      digest: expectedDigest ?? actualDigest,
      logicalBytes,
      ...(allocatedBytes !== undefined ? { allocatedBytes } : {}),
      entryCount: entries.length,
      capturedAt,
    },
    ...(deviceDigest !== undefined ? { deviceDigest } : {}),
    ...(renamedDigest !== undefined ? { renamedDigest } : {}),
    ...(remountedRenamedDigest !== undefined ? { remountedRenamedDigest } : {}),
  };
}

function toCompactCapture(capture: Capture | CompactCapture): CompactCapture {
  if (!("entries" in capture)) {
    return {
      snapshot: capture.snapshot,
      ...(capture.deviceDigest !== undefined
        ? { deviceDigest: capture.deviceDigest }
        : {}),
      ...(capture.renamedDigest !== undefined
        ? { renamedDigest: capture.renamedDigest }
        : {}),
      ...(capture.remountedRenamedDigest !== undefined
        ? { remountedRenamedDigest: capture.remountedRenamedDigest }
        : {}),
    };
  }

  return summarizeEntries(
    capture.entries,
    capture.snapshot.logicalBytes,
    capture.snapshot.capturedAt,
    capture.snapshot.digest,
    capture.snapshot.allocatedBytes,
  );
}

function phaseCapture(manifest: Manifest): CompactCapture | null {
  if (!("capture" in manifest.phase) || manifest.phase.capture === null)
    return null;

  const current = manifest.phase.capture;

  return "entries" in current
    ? summarizeEntries(
        current.entries,
        current.snapshot.logicalBytes,
        current.snapshot.capturedAt,
        current.snapshot.digest,
        current.snapshot.allocatedBytes,
      )
    : current;
}

function phaseAuthority(manifest: Manifest) {
  if (manifest.phase.kind === "proposed")
    return { grant: manifest.phase.grant, reviewedAt: null };

  if (
    "authority" in manifest.phase &&
    manifest.phase.authority.kind === "granted"
  )
    return manifest.phase.authority;

  return { grant: null, reviewedAt: null };
}

export function createManagedHost(options: ManagedHostOptions) {
  const now = options.now ?? Date.now;
  const inspectProcesses = options.inspectProcesses ?? inspectManagedProcesses;
  const mounts = options.mountInspection ?? managedMountInspection;
  const home = path.resolve(options.homeDirectory ?? os.homedir());
  const stateRoot = path.join(options.dataDir, "managed-cleanup");
  const manifestsRoot = path.join(stateRoot, "allocations");
  const receiptsRoot = path.join(stateRoot, "output-receipts");

  const receiptSchema = z
    .object({
      allocationId: managedIdSchema,
      hostId: managedHostIdSchema,
      ownerThreadId: managedThreadIdSchema,
      projectId: managedProjectIdSchema.nullable(),
      revision: z.number().int().positive(),
      snapshot: managedSnapshotSchema,
      closeout: managedCloseoutSchema,
      verification: outputVerificationSchema,
    })
    .strict();

  let keeperRevision = 0;
  const queues = new Map<string, Promise<unknown>>();
  const volumes = new Map<string, Promise<string | null>>();
  let initialization: Promise<Installation> | null = null;

  function platformHold() {
    return process.platform === "win32"
      ? {
          code: "platform-unsupported",
          message:
            "Windows metadata files are flushed and atomically renamed, but Node cannot flush directory entries on this host. Crash durability is limited and physical cleanup remains unsupported.",
          at: now(),
        }
      : null;
  }

  function atomicWrite(target: string, value: unknown) {
    return atomicWriteFile(target, value, { dirMode: 0o700 });
  }

  async function directoryIdentity(target: string) {
    const stats = await fs.lstat(target, { bigint: true });

    if (!stats.isDirectory() || stats.isSymbolicLink())
      throw new Held(
        "path-identity",
        "A managed parent is no longer an ordinary directory.",
      );

    const dev = String(stats.dev);
    let pending = volumes.get(dev);

    if (pending === undefined) {
      pending = (options.volumeIdentity ?? nativeVolumeIdentity)(target);
      volumes.set(dev, pending);
    }

    let volumeId: string | null;

    try {
      volumeId = await pending;
    } catch (error) {
      if (volumes.get(dev) === pending) volumes.delete(dev);
      throw error;
    }

    return { ...identity(stats), ...(volumeId === null ? {} : { volumeId }) };
  }

  async function initialize() {
    if (initialization) return initialization;
    initialization = (async () => {
      await fs.mkdir(manifestsRoot, { recursive: true, mode: 0o700 });
      const file = path.join(stateRoot, "installation.json");

      try {
        return installationSchema.parse(
          JSON.parse(await fs.readFile(file, "utf8")),
        );
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }

      const id = randomUUID();
      const scratch = path.join(home, "scratch");
      const omnyo = path.join(scratch, "omnyo");
      const parents = [home, scratch, omnyo];

      let createdRoot = false;

      try {
        for (const parent of parents) {
          if (parent !== home)
            await fs.mkdir(parent, { recursive: true, mode: 0o700 });
          await directoryIdentity(parent);
        }

        const root = path.join(omnyo, `${id}--managed-cleanup`);
        await fs.mkdir(root, { mode: 0o700 });
        createdRoot = true;
        const anchors = [];

        for (const target of [...parents, root])
          anchors.push({
            path: target,
            identity: await directoryIdentity(target),
          });
        const installation = { version: 1, id, anchors } satisfies Installation;
        await atomicWrite(path.join(root, ".managed-cleanup.json"), {
          version: 1,
          installationId: id,
        });
        await atomicWrite(file, installation);

        return installation;
      } catch (error) {
        if (!createdRoot) initialization = null;
        throw error;
      }
    })();

    return initialization;
  }

  function rootFor(installation: Installation) {
    return path.join(
      home,
      "scratch",
      "omnyo",
      `${installation.id}--managed-cleanup`,
    );
  }

  function paths(manifest: ContainerIdentity, installation: Installation) {
    const owner = path.join(rootFor(installation), manifest.ownerThreadId);
    const container = path.join(owner, manifest.id);

    return {
      owner,
      container,
      payload: path.join(container, "payload"),
      quarantine: path.join(container, "quarantine"),
    };
  }

  async function validateNamespace(installation: Installation) {
    const expected = [
      home,
      path.join(home, "scratch"),
      path.join(home, "scratch", "omnyo"),
      rootFor(installation),
    ];

    if (installation.anchors.length !== expected.length)
      throw new Held(
        "path-identity",
        "The managed namespace anchors are incomplete.",
      );

    for (const [index, target] of expected.entries()) {
      const anchor = installation.anchors[index];

      if (
        !anchor ||
        anchor.path !== target ||
        !sameIdentity(await directoryIdentity(target), anchor.identity)
      )
        throw new Held(
          "path-identity",
          "The managed namespace identity changed.",
        );
    }

    const markerStats = await fs.lstat(
      path.join(rootFor(installation), ".managed-cleanup.json"),
    );

    if (!markerStats.isFile() || markerStats.isSymbolicLink())
      throw new Held(
        "path-identity",
        "The managed namespace marker is not an ordinary file.",
      );

    const marker = z
      .object({ version: z.literal(1), installationId: managedIdSchema })
      .strict()
      .parse(
        JSON.parse(
          await fs.readFile(
            path.join(rootFor(installation), ".managed-cleanup.json"),
            "utf8",
          ),
        ),
      );

    if (marker.installationId !== installation.id)
      throw new Held("path-identity", "The managed namespace marker changed.");
  }

  async function validateContainer(
    manifest: ContainerIdentity,
    installation: Installation,
  ) {
    const current = paths(manifest, installation);

    if (
      !sameIdentity(
        await directoryIdentity(current.owner),
        manifest.ownerIdentity,
      ) ||
      !sameIdentity(
        await directoryIdentity(current.container),
        manifest.containerIdentity,
      )
    )
      throw new Held(
        "path-identity",
        "The allocation parent identity changed.",
      );
  }

  async function validateParents(
    manifest: Manifest,
    installation: Installation,
  ) {
    await validateNamespace(installation);
    await validateContainer(manifest, installation);
  }

  function manifestPath(id: string) {
    managedIdSchema.parse(id);

    return path.join(manifestsRoot, `${id}.json`);
  }

  function readManifest(id: string) {
    return fs.readFile(manifestPath(id));
  }

  function validateEntriesStrict(raw: unknown): Entry[] {
    if (!Array.isArray(raw))
      throw new Error("The allocation capture entries must be an array.");

    for (let index = 0; index < raw.length; index++) {
      const value = raw[index] as Record<string, unknown> | null;

      if (value === null || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid allocation capture entry.");

      if (Object.keys(value).length !== 10)
        throw new Error("Invalid allocation capture entry fields.");

      const kind = value.kind;

      if (
        typeof value.relative !== "string" ||
        (kind !== "directory" && kind !== "file" && kind !== "symlink") ||
        typeof value.dev !== "string" ||
        typeof value.ino !== "string" ||
        typeof value.mode !== "string" ||
        typeof value.nlink !== "string" ||
        typeof value.size !== "string" ||
        typeof value.mtimeNs !== "string" ||
        typeof value.ctimeNs !== "string" ||
        (value.link !== null && typeof value.link !== "string")
      )
        throw new Error("Invalid allocation capture entry.");
    }

    return raw as Entry[];
  }

  function validateManifest(raw: unknown): {
    manifest: Manifest;
    migrated: boolean;
  } {
    let migrated = false;
    let candidate = raw;

    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const record = raw as {
        version?: unknown;
        phase?: { capture?: { entries?: unknown; snapshot?: unknown } | null };
      };

      const phase = record.phase;

      if (
        phase !== null &&
        typeof phase === "object" &&
        !Array.isArray(phase) &&
        phase.capture !== null &&
        typeof phase.capture === "object" &&
        !Array.isArray(phase.capture) &&
        "entries" in phase.capture &&
        phase.capture.entries !== undefined
      ) {
        const entries = validateEntriesStrict(phase.capture.entries);
        const snapshot = managedSnapshotSchema.parse(phase.capture.snapshot);

        const compact = summarizeEntries(
          entries,
          snapshot.logicalBytes,
          snapshot.capturedAt,
          snapshot.digest,
          snapshot.allocatedBytes,
        );

        migrated = true;
        candidate = {
          ...record,
          version: 2,
          phase: { ...phase, capture: compact },
        };
      } else if (record.version === 1) {
        migrated = true;
        candidate = { ...record, version: 2 };
      }
    }

    const manifest = manifestSchema.parse(candidate);

    return { manifest, migrated };
  }

  function parseManifest(id: string, raw: Buffer) {
    const parsed = validateManifest(JSON.parse(raw.toString("utf8")));

    if (parsed.manifest.id !== id)
      throw new Error("The allocation manifest identity changed.");

    return parsed;
  }

  async function unlinkManifest(id: string) {
    try {
      await fs.unlink(manifestPath(id));
      keeperRevision++;
      await syncDirectory(manifestsRoot);
    } catch (error) {
      if (!hasCode(error, "ENOENT")) throw error;
    }

    inventoryCache.delete(id);
  }

  async function pruneManifest(id: string) {
    await unlinkManifest(id);
    await finishReservation(home, id);
  }

  async function canPruneMissingPayload(
    manifest: Manifest,
    installation: Installation,
    ensureNamespace?: () => Promise<void>,
  ) {
    if (
      manifest.phase.kind !== "proposed" &&
      manifest.phase.kind !== "approved"
    )
      return false;

    if (
      manifest.storage?.expectedOutputs?.length ||
      manifest.closeout?.retainedOutputs.length ||
      manifest.consumers.some((consumer) => consumer.releasedAt === null)
    )
      return false;

    try {
      if (ensureNamespace) await ensureNamespace();
      else await validateNamespace(installation);

      try {
        await validateContainer(manifest, installation);
      } catch (error) {
        if (!hasCode(error, "ENOENT")) return false;

        if (ensureNamespace) await ensureNamespace();
        else await validateNamespace(installation);

        return !(await statOrNull(paths(manifest, installation).container));
      }

      return !(await statOrNull(currentPath(manifest, installation)));
    } catch {
      return false;
    }
  }

  async function preserveOutputReceipt(manifest: Manifest) {
    if (!manifest.closeout?.retainedOutputs.length) return;

    const receipt = receiptSchema.parse({
      allocationId: manifest.id,
      hostId: manifest.hostId,
      ownerThreadId: manifest.ownerThreadId,
      projectId: manifest.projectId,
      revision: manifest.revision,
      snapshot: phaseCapture(manifest)?.snapshot,
      closeout: manifest.closeout,
      verification: manifest.outputVerification,
    });

    await atomicWrite(path.join(receiptsRoot, manifest.id + ".json"), receipt);
    await syncDirectory(stateRoot);
    keeperRevision++;
  }

  async function keeperPaths() {
    const paths = new Set<string>();

    for (const root of [manifestsRoot, receiptsRoot]) {
      const directory = await statOrNull(root);

      if (!directory) continue;

      if (!directory.isDirectory())
        throw new Error("Unsafe managed output records directory.");

      const entries = (await fs.readdir(root)).filter((name) =>
        name.endsWith(".json"),
      );

      for (let index = 0; index < entries.length; index += 16) {
        await Promise.all(
          entries.slice(index, index + 16).map(async (name) => {
            const id = managedIdSchema.parse(name.slice(0, -5));
            const file = path.join(root, name);
            const stats = await fs.lstat(file, { bigint: true });

            if (!stats.isFile() || stats.nlink !== 1n)
              throw new Error("Expected physical managed output records.");
            const raw = await fs.readFile(file);

            if (root === manifestsRoot) {
              const { manifest } = parseManifest(id, raw);

              for (const expected of manifest.storage?.expectedOutputs ?? [])
                paths.add(expected);

              for (const output of manifest.closeout?.retainedOutputs ?? [])
                paths.add(output.path);
            } else {
              const receipt = receiptSchema.parse(
                JSON.parse(raw.toString("utf8")),
              );

              if (receipt.allocationId !== id)
                throw new Error("Managed output record identity changed.");

              for (const output of receipt.closeout.retainedOutputs)
                paths.add(output.path);
            }
          }),
        );
      }
    }

    return [...paths];
  }

  async function writeCompactManifest(manifest: Manifest) {
    const compact: Manifest =
      "capture" in manifest.phase && manifest.phase.capture !== null
        ? {
            ...manifest,
            version: 2,
            phase: {
              ...manifest.phase,
              capture: toCompactCapture(manifest.phase.capture),
            },
          }
        : { ...manifest, version: 2 };

    manifestSchema.parse(compact);
    await atomicWrite(manifestPath(compact.id), compact);
    keeperRevision++;

    return compact;
  }

  async function load(id: string) {
    const { manifest, migrated } = parseManifest(id, await readManifest(id));

    if (migrated && manifest.phase.kind !== "removed")
      return writeCompactManifest(manifest);

    return manifest;
  }

  async function save(manifest: Manifest) {
    if (manifest.phase.kind === "removed") {
      await unlinkManifest(manifest.id);
      await finishReservation(home, manifest.id);

      return;
    }

    await writeCompactManifest(manifest);
    inventoryCache.delete(manifest.id);

    if (manifest.phase.kind === "quarantined")
      await finishReservation(home, manifest.id);
  }

  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const key = "namespace";
    const previous = queues.get(key) ?? Promise.resolve();

    const next = previous
      .catch(() => undefined)
      .then(() => {
        volumes.clear();

        return action();
      });

    queues.set(key, next);
    void next
      .finally(() => {
        if (queues.get(key) === next) queues.delete(key);
      })
      .catch(() => undefined);

    return next;
  }

  function currentPath(manifest: Manifest, installation: Installation) {
    const current = paths(manifest, installation);

    return ["quarantined", "purge-intent", "restore-intent"].includes(
      manifest.phase.kind,
    )
      ? current.quarantine
      : current.payload;
  }

  function project(
    manifest: Manifest,
    installation: Installation,
  ): ManagedAllocation {
    const capture = phaseCapture(manifest);
    const authority = phaseAuthority(manifest);

    const quarantinedAt =
      "quarantinedAt" in manifest.phase ? manifest.phase.quarantinedAt : null;

    return {
      id: manifest.id,
      hostId: manifest.hostId,
      ownerThreadId: manifest.ownerThreadId,
      projectId: manifest.projectId,
      purpose: manifest.purpose,
      disposition: manifest.disposition,
      storage: manifest.storage,
      closeout: manifest.closeout,
      ...(manifest.outputVerification && {
        outputVerification: {
          ...manifest.outputVerification,
          outputs: manifest.outputVerification.outputs.map((output) =>
            output.sourceRelativePath ? output : { path: output.path },
          ),
        },
      }),
      ...(manifest.revocation && { revocation: manifest.revocation }),
      createdAt: manifest.createdAt,
      revision: manifest.revision,
      phase: manifest.phase.kind,
      path: currentPath(manifest, installation),
      originalPath: paths(manifest, installation).payload,
      snapshot: capture?.snapshot ?? null,
      grant: authority.grant,
      reviewedAt: authority.reviewedAt,
      quarantinedAt,
      purgeEligibleAt:
        quarantinedAt === null ? null : quarantinedAt + MANAGED_HOLDING_MS,
      hold: manifest.hold,
      consumers: manifest.consumers,
      removedLogicalBytes:
        manifest.phase.kind === "removed"
          ? manifest.phase.removedLogicalBytes
          : 0,
      reason: manifest.reason,
    };
  }

  function exact(manifest: Manifest, input: Exact) {
    if (
      input.revision !== manifest.revision ||
      input.snapshotDigest !== (phaseCapture(manifest)?.snapshot.digest ?? null)
    )
      throw new Error(
        "The allocation changed; inspect it and use its current revision and snapshot.",
      );
  }

  function suspensionBinding(
    manifest: Manifest,
    grant: NonNullable<ManagedAllocation["grant"]>,
  ) {
    return digest([
      grant,
      manifest.id,
      manifest.createdAt,
      manifest.hostId,
      manifest.ownerThreadId,
      manifest.projectId,
      manifest.disposition,
      manifest.storage,
      manifest.payloadIdentity,
      phaseCapture(manifest)?.snapshot.digest,
      manifest.closeout,
      manifest.keeperDigest,
      manifest.outputVerification,
      manifest.consumers,
    ]);
  }

  function revoke(
    manifest: Manifest,
    capture: CompactCapture | Capture | null = phaseCapture(manifest),
    reason = "snapshot-changed",
  ) {
    manifest.revocation = { at: now(), reason };
    delete manifest.suspension;
    const { grant } = phaseAuthority(manifest);

    if (
      reason === "owner-ack-missing" &&
      grant?.kind === "native-release" &&
      !grant.recovery &&
      grant.producer &&
      grant.continuity &&
      manifest.hold === null &&
      manifest.disposition === "disposable-when-owner-ends" &&
      manifest.closeout?.outcome === "success" &&
      manifest.closeout.retainedOutputs.length > 0 &&
      manifest.closeout.retainedOutputs.every(
        (output) => output.sourceRelativePath,
      ) &&
      manifest.outputVerification?.outputs.length ===
        manifest.closeout.retainedOutputs.length &&
      (manifest.phase.kind === "proposed" ||
        manifest.phase.kind === "approved" ||
        manifest.phase.kind === "quarantined")
    ) {
      manifest.revocation.suspended = grant.continuity;
      manifest.suspension = {
        grant,
        binding: suspensionBinding(manifest, grant),
        revision: manifest.revision + 1,
      };
    }

    const compact = capture === null ? null : toCompactCapture(capture);

    if (!manifest.closeout?.retainedOutputs.length) {
      manifest.closeout = null;

      if (manifest.keeperDigest === digest([])) delete manifest.keeperDigest;
    }

    switch (manifest.phase.kind) {
      case "removed":
        return;
      case "quarantined":
      case "quarantine-intent":
      case "purge-intent":
        manifest.phase = { ...manifest.phase, authority: { kind: "revoked" } };

        return;
      case "restore-intent":
        return;
      case "allocated":
      case "kept":
      case "proposed":
      case "approved":
        manifest.phase = { kind: "kept", capture: compact };

        return;
      default: {
        const impossible: never = manifest.phase;
        throw impossible;
      }
    }
  }

  function hold(manifest: Manifest, error: unknown) {
    if (hasCode(error, "ENOENT"))
      error = new Held(
        "path-missing",
        "A required allocation path is missing. The recorded snapshot is preserved pending inspection.",
      );

    manifest.hold = {
      code: error instanceof Held ? error.code : "inspection-failed",
      message:
        error instanceof Held
          ? error.message
          : "The allocation could not be inspected completely; its files remain held.",
      at: now(),
    };
  }

  async function statEntry(
    target: string,
    relative: string,
    rootDev: string,
  ): Promise<{ entry: Entry; allocatedBytes: number | null }> {
    const stats = await fs.lstat(target, { bigint: true });

    if (String(stats.dev) !== rootDev)
      throw new Held(
        "mount-boundary",
        "The allocation crosses a filesystem device boundary.",
      );

    const kind = stats.isSymbolicLink()
      ? "symlink"
      : stats.isDirectory()
        ? "directory"
        : stats.isFile()
          ? "file"
          : null;

    if (kind === null)
      throw new Held(
        "special-file",
        "The allocation contains a special filesystem object.",
      );

    let allocatedBytes: number | null = 0;

    if (kind === "file") {
      if (typeof stats.blocks === "bigint" && stats.blocks >= 0n) {
        const blockBytes = stats.blocks * 512n;
        const diskBytes = blockBytes < stats.size ? blockBytes : stats.size;
        allocatedBytes = Number(diskBytes);
      } else {
        allocatedBytes = null;
      }
    }

    return {
      entry: {
        relative,
        kind,
        ...identity(stats),
        mode: String(stats.mode),
        nlink: String(stats.nlink),
        size: String(stats.size),
        mtimeNs: String(stats.mtimeNs),
        ctimeNs: String(stats.ctimeNs),
        link: kind === "symlink" ? await fs.readlink(target) : null,
      },
      allocatedBytes,
    };
  }

  async function entry(
    target: string,
    relative: string,
    rootDev: string,
  ): Promise<Entry> {
    return (await statEntry(target, relative, rootDev)).entry;
  }

  async function measureAllocatedBytes(
    rootPath: string,
    signal?: AbortSignal,
  ): Promise<number | undefined> {
    const started = Date.now();
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    let seen = 0;
    let total = 0;

    try {
      const root = await fs.lstat(rootPath, { bigint: true });

      if (!root.isDirectory() || root.isSymbolicLink()) return undefined;
      const rootDev = root.dev;
      const stack = [rootPath];

      while (stack.length > 0) {
        signal?.throwIfAborted();

        if (Date.now() - started > 2_000) return undefined;
        const currentDir = stack.pop()!;
        const dir = await fs.opendir(currentDir);

        try {
          for await (const dirent of dir) {
            signal?.throwIfAborted();

            if (++seen > maxEntries || Date.now() - started > 2_000)
              return undefined;
            const childPath = path.join(currentDir, dirent.name);
            const stats = await fs.lstat(childPath, { bigint: true });

            if (stats.dev !== rootDev || stats.isSymbolicLink()) continue;

            if (stats.isDirectory()) {
              stack.push(childPath);
            } else if (stats.isFile()) {
              if (typeof stats.blocks !== "bigint" || stats.blocks < 0n)
                return undefined;
              const blockBytes = stats.blocks * 512n;

              const diskBytes =
                blockBytes < stats.size ? blockBytes : stats.size;

              total += Number(diskBytes);

              if (!Number.isSafeInteger(total)) return undefined;
            }
          }
        } finally {
          await dir.close().catch(() => {});
        }
      }

      return total;
    } catch {
      return undefined;
    }
  }

  async function assertNoMounts(target: string, signal?: AbortSignal) {
    try {
      const snapshot = await mounts.inspect(signal);

      if (snapshot.kind === "unsupported") return;

      if (
        snapshot.mountPoints.some(
          (point) => point === target || point.startsWith(`${target}/`),
        )
      )
        throw new Held(
          "mount-boundary",
          "The allocation contains a mounted filesystem, including a same-device bind mount, and remains protected.",
        );
    } catch (error) {
      if (error instanceof Held) throw error;
      throw new Held(
        "mount-inspection-unknown",
        "The native mount table could not be inspected completely; physical cleanup remains held.",
      );
    }
  }

  function sensitive(target: string) {
    return target
      .split(path.sep)
      .some((part) =>
        /^(?:\.git|\.hg|\.svn|\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.npmrc|\.git-credentials|\.env(?:\..*)?|keychains|credentials(?:\..*)?|secrets?(?:\..*)?|auth\.json|tokens?\.json|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:p12|p8|pem|key|pfx|kdbx|mobileprovision|safetensors|gguf))$/iu.test(
          part,
        ),
      );
  }

  async function hashKeeperFile(
    target: string,
    expected: Entry,
    scan: KeeperScan,
    signal?: AbortSignal,
  ) {
    if (expected.nlink !== "1")
      throw new Held(
        "keeper-unsafe",
        "Output verification cannot read hard links.",
      );

    if (sensitive(target))
      throw new Held(
        "keeper-unsafe",
        "Credential stores and protected files cannot be used for output verification.",
      );
    const size = Number(expected.size);

    if (size > scan.bytesLeft)
      throw new Held(
        "inspection-bound",
        "Output files exceed the combined 64 MiB content inspection bound.",
      );
    scan.bytesLeft -= size;

    const file = await fs.open(
      target,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );

    try {
      const current = await file.stat({ bigint: true });

      if (
        !current.isFile() ||
        current.nlink !== 1n ||
        !sameIdentity(identity(current), expected) ||
        String(current.size) !== expected.size ||
        String(current.ctimeNs) !== expected.ctimeNs
      )
        throw new Held(
          "keeper-changed",
          "A keeper file changed before inspection.",
        );
      const hash = createHash("sha256");
      let read = 0;

      for await (const chunk of file.createReadStream({
        start: 0,
        end: size,
        signal,
        autoClose: false,
      })) {
        if (
          Date.now() - scan.started >
          (options.maxScanMs ?? DEFAULT_KEEPER_SCAN_MS)
        )
          throw new Held(
            "inspection-bound",
            "Keeper content inspection exceeded its time bound.",
          );
        hash.update(chunk);
        read += chunk.length;
      }

      const after = await file.stat({ bigint: true });

      if (
        read !== size ||
        after.nlink !== 1n ||
        String(after.size) !== expected.size ||
        String(after.ctimeNs) !== expected.ctimeNs ||
        !sameIdentity(identity(after), expected)
      )
        throw new Held(
          "keeper-changed",
          "A keeper file changed during inspection.",
        );
      scan.hashes.push(hash.digest("hex"));
    } finally {
      await file.close();
    }
  }

  async function capture(
    target: string,
    signal?: AbortSignal,
    keeper?: KeeperScan,
    investigating = false,
  ): Promise<Capture> {
    const started = keeper?.started ?? Date.now();
    let lastProgress = started;
    let progressCount = 0;
    await assertNoMounts(target, signal);
    const root = await fs.lstat(target, { bigint: true });

    if (!root.isDirectory() || root.isSymbolicLink())
      throw new Held(
        "root-identity",
        "The allocation root is no longer an ordinary directory.",
      );
    const entries: Entry[] = [];
    let logicalBytes = 0;
    let allocatedBytes = 0;
    let hasAllocated = true;

    const batchSize = 32;

    const filePath = (relative: string) =>
      relative ? path.join(target, relative) : target;

    const readStatEntry = (relative: string) =>
      statEntry(filePath(relative), relative, String(root.dev));

    const readEntry = (relative: string) =>
      entry(filePath(relative), relative, String(root.dev));

    function recordProgress(count: number) {
      if (count > 0) {
        progressCount += count;
        lastProgress = Date.now();
      }
    }

    function touchProgress() {
      lastProgress = Date.now();
    }

    function checkTime() {
      signal?.throwIfAborted();
      const current = Date.now();

      if (keeper) {
        if (current - started > (options.maxScanMs ?? DEFAULT_KEEPER_SCAN_MS))
          throw new Held(
            "inspection-bound",
            "The metadata scan exceeded its time bound.",
          );

        return;
      }

      if (options.maxScanMs !== undefined) {
        if (current - started > options.maxScanMs)
          throw new Held(
            "inspection-bound",
            "The metadata scan exceeded its time bound.",
          );

        return;
      }

      const maxTotalMs = Math.min(
        DEFAULT_ALLOCATION_MAX_SCAN_MS,
        DEFAULT_ALLOCATION_STALL_MS + progressCount * SCAN_MS_PER_ENTRY,
      );

      if (
        current - lastProgress > DEFAULT_ALLOCATION_STALL_MS ||
        current - started > maxTotalMs
      )
        throw new Held(
          "inspection-bound",
          "The metadata scan exceeded its time bound.",
        );
    }

    async function metadata(relatives: string[]) {
      checkTime();
      const results = await Promise.allSettled(relatives.map(readEntry));
      checkTime();

      return results.map((result) => {
        if (result.status === "rejected") throw result.reason;

        return result.value;
      });
    }

    async function metadataWithAllocated(relatives: string[]) {
      checkTime();
      const results = await Promise.allSettled(relatives.map(readStatEntry));
      checkTime();

      return results.map((result) => {
        if (result.status === "rejected") throw result.reason;

        return result.value;
      });
    }

    function checkCount(count: number) {
      const remaining = keeper
        ? keeper.entriesLeft
        : (options.maxEntries ?? DEFAULT_MAX_ENTRIES) - entries.length;

      if (count > remaining)
        throw new Held(
          "inspection-bound",
          "The metadata scan exceeded its entry bound.",
        );
    }

    function recordAllocated(amount: number | null) {
      if (amount === null) {
        hasAllocated = false;

        return;
      }

      if (!hasAllocated) return;
      allocatedBytes += amount;

      if (!Number.isSafeInteger(allocatedBytes)) hasAllocated = false;
    }

    async function walk(
      relative: string,
      fetched?: { entry: Entry; allocatedBytes: number | null },
    ) {
      checkTime();
      checkCount(1);
      const targetPath = filePath(relative);
      const result = fetched ?? (await readStatEntry(relative));

      if (fetched === undefined) {
        checkTime();
        recordProgress(1);
      }

      const current = result.entry;
      entries.push(current);

      if (keeper) {
        keeper.entriesLeft--;

        if (current.kind === "symlink")
          throw new Held(
            "keeper-unsafe",
            "Directory keepers cannot contain symbolic links.",
          );

        if (current.kind === "file")
          await hashKeeperFile(targetPath, current, keeper, signal);
      }

      if (current.kind === "file") {
        logicalBytes += Number(current.size);
        recordAllocated(result.allocatedBytes);
      }

      if (!Number.isSafeInteger(logicalBytes))
        throw new Held(
          "inspection-bound",
          "The logical byte count exceeded its exact reporting bound.",
        );

      if (current.kind !== "directory") return;

      if (keeper && sensitive(targetPath))
        throw new Held(
          "keeper-unsafe",
          "Credential stores and protected directories cannot be used for output verification.",
        );

      if (investigating && sensitive(relative)) return;
      const names: string[] = [];

      for await (const child of await fs.opendir(targetPath)) {
        checkTime();
        checkCount(names.length + 1);

        if (child.name.includes("\uFFFD"))
          throw new Held(
            "keeper-unsafe",
            "Cannot verify an ambiguous file name.",
          );
        names.push(child.name);

        if (names.length % 256 === 0) touchProgress();
      }

      names.sort();

      for (let offset = 0; offset < names.length; offset += batchSize) {
        const batch = names.slice(offset, offset + batchSize).map((name) => {
          if (name === "storage-retention.json")
            throw new Held(
              "retention-receipt",
              "A storage retention receipt preserves this whole allocation.",
            );

          return relative ? path.join(relative, name) : name;
        });

        checkCount(batch.length);
        const fetchedChildren = await metadataWithAllocated(batch);
        recordProgress(batch.length);

        for (const fetchedChild of fetchedChildren) {
          const child = fetchedChild.entry;
          const name = path.basename(child.relative);

          if ([".git", ".hg", ".svn"].includes(name)) {
            const parent = path.dirname(child.relative);

            if (
              name !== ".git" ||
              child.kind !== "file" ||
              child.size !== "0" ||
              child.nlink !== "1" ||
              !/^sdists-v[0-9]+$/.test(path.basename(parent)) ||
              path.basename(path.dirname(parent)) !== "uv"
            )
              throw new Held(
                "repository",
                "The allocation contains a repository and remains protected.",
              );
          }

          await walk(
            child.relative,
            child.kind === "directory" ? undefined : fetchedChild,
          );
        }
      }
    }

    await walk("");

    for (let offset = 0; offset < entries.length;) {
      const batch: Entry[] = [];

      while (offset < entries.length && batch.length < batchSize) {
        const expected = entries[offset++]!;
        batch.push(expected);

        if (expected.kind === "directory") break;
      }

      const observed = await metadata(batch.map((x) => x.relative));

      if (observed.some((actual, i) => !sameEntry(actual, batch[i]!)))
        throw new Held(
          "snapshot-changed",
          "The allocation changed during inspection.",
        );
      recordProgress(batch.length);
    }

    const summary = summarizeEntries(
      entries,
      logicalBytes,
      now(),
      undefined,
      hasAllocated ? allocatedBytes : undefined,
    );

    return {
      ...summary,
      entries,
    };
  }

  function sameAfterRename(before: Entry[], after: Entry[]) {
    return (
      before.length > 0 &&
      before.length === after.length &&
      before.every((entry, index) => {
        const current = after[index];

        return current
          ? sameEntry(entry, current, { ignoreCtime: index === 0 })
          : false;
      })
    );
  }

  function matchesStoredCapture(
    manifest: Manifest,
    observed: Capture,
    renamed = false,
  ) {
    const saved = phaseCapture(manifest);
    const current = observed.entries[0];

    if (
      !saved ||
      !current ||
      saved.snapshot.entryCount !== observed.snapshot.entryCount ||
      saved.snapshot.logicalBytes !== observed.snapshot.logicalBytes
    )
      return false;

    if (saved.snapshot.digest === observed.snapshot.digest) return true;

    const remounted = manifest.payloadIdentity.dev !== current.dev;

    if (!renamed && !remounted) return false;

    if (remounted) {
      if (
        !manifest.payloadIdentity.volumeId ||
        saved.deviceDigest === undefined ||
        observed.deviceDigest === undefined
      )
        return false;

      if (renamed) {
        return (
          saved.remountedRenamedDigest !== undefined &&
          observed.remountedRenamedDigest !== undefined &&
          saved.remountedRenamedDigest === observed.remountedRenamedDigest
        );
      }

      return saved.deviceDigest === observed.deviceDigest;
    }

    return (
      saved.renamedDigest !== undefined &&
      observed.renamedDigest !== undefined &&
      saved.renamedDigest === observed.renamedDigest
    );
  }

  async function fresh(
    manifest: Manifest,
    installation: Installation,
    signal?: AbortSignal,
    target = currentPath(manifest, installation),
    investigating = false,
  ) {
    await validateParents(manifest, installation);
    const verified = await directoryIdentity(target);

    if (!sameIdentity(verified, manifest.payloadIdentity))
      throw new Held(
        "root-identity",
        "The host-created allocation root identity changed.",
      );
    const observed = await capture(target, signal, undefined, investigating);
    const root = observed.entries[0];

    if (!root || !sameIdentity(verified, root))
      throw new Held(
        "root-identity",
        "The allocation root changed during inspection.",
      );

    return observed;
  }

  function assertDeclaration(manifest: Manifest, observed: Capture) {
    if (manifest.storage === null)
      throw new Held(
        "storage-declaration-unknown",
        "This legacy allocation has no storage declaration. Its files remain protected; no budget or cleanup approval is inferred.",
      );

    if (observed.snapshot.logicalBytes > manifest.storage.budgetBytes)
      throw new Held(
        "storage-budget-exceeded",
        "The allocation exceeds its declared logical-byte budget. Stop new production and record a native budget extension or keep decision; existing files remain protected.",
      );
  }

  async function assertIdle(target: string, signal?: AbortSignal) {
    const inspection = await inspectProcesses(target, signal);

    if (inspection.kind !== "idle")
      throw new Held(
        inspection.kind === "busy"
          ? "process-busy"
          : "process-inspection-unknown",
        inspection.message,
      );
  }

  function assertConsumers(manifest: Manifest, settled: string[]) {
    if (
      manifest.consumers.some(
        (consumer) =>
          consumer.releasedAt === null && !settled.includes(consumer.threadId),
      )
    )
      throw new Held(
        "consumer-hold",
        "A declared consumer has not released its allocation hold.",
      );
  }

  async function inspectUnlocked(
    manifest: Manifest,
    installation: Installation,
    signal?: AbortSignal,
  ) {
    if (manifest.phase.kind === "removed") {
      await save(manifest);

      return null;
    }

    if (manifest.phase.kind.endsWith("-intent")) {
      const nextHold = {
        code: "reconciliation-required",
        message:
          "An interrupted physical transition requires reconciliation; no deletion will be replayed.",
        at: now(),
      };

      if (
        manifest.hold?.code !== nextHold.code ||
        manifest.hold.message !== nextHold.message
      ) {
        manifest.hold = nextHold;
        await save(manifest);
      }

      return null;
    }

    let verified: Capture | null = null;

    const beforeState = JSON.stringify({
      revision: manifest.revision,
      phase: manifest.phase.kind,
      snapshot: phaseCapture(manifest)?.snapshot.digest ?? null,
      holdCode: manifest.hold?.code ?? null,
      holdMessage: manifest.hold?.message ?? null,
    });

    try {
      const observed = await fresh(manifest, installation, signal);
      const compact = toCompactCapture(observed);
      const previous = phaseCapture(manifest);

      if (!matchesStoredCapture(manifest, observed)) {
        manifest.revision++;

        if (manifest.phase.kind === "quarantined") {
          manifest.revocation = { at: now(), reason: "snapshot-changed" };
          manifest.phase = {
            ...manifest.phase,
            capture: compact,
            authority: { kind: "revoked" },
            quarantinedAt: Math.max(manifest.phase.quarantinedAt, now()),
          };
        } else if (
          manifest.phase.kind === "allocated" ||
          (previous === null && manifest.phase.kind === "kept")
        )
          manifest.phase = { ...manifest.phase, capture: compact };
        else revoke(manifest, compact);
      }

      assertDeclaration(manifest, observed);
      manifest.hold = platformHold();

      if (manifest.hold === null) verified = observed;
    } catch (error) {
      if (signal?.aborted) throw error;

      if (
        hasCode(error, "ENOENT") &&
        (await canPruneMissingPayload(manifest, installation))
      ) {
        manifest.phase = {
          kind: "removed",
          removedLogicalBytes: 0,
          removedAt: now(),
        };
        manifest.revision++;
        manifest.hold = null;
        manifest.reason = "Allocation payload no longer exists; pruned.";
        await save(manifest);

        return null;
      }

      hold(manifest, error);
    }

    const afterState = JSON.stringify({
      revision: manifest.revision,
      phase: manifest.phase.kind,
      snapshot: phaseCapture(manifest)?.snapshot.digest ?? null,
      holdCode: manifest.hold?.code ?? null,
      holdMessage: manifest.hold?.message ?? null,
    });

    if (afterState !== beforeState) await save(manifest);

    return verified;
  }

  async function allocate(raw: ManagedHostAllocate, signal?: AbortSignal) {
    const input = managedHostAllocateSchema.parse(raw);

    return serialize(async () => {
      const installation = await initialize();
      signal?.throwIfAborted();

      const requestFile = path.join(
        stateRoot,
        "requests",
        `${digest([input.ownerThreadId, input.requestKey])}.json`,
      );

      const requestSchema = z
        .object({
          id: managedIdSchema,
          ownerThreadId: managedThreadIdSchema,
          requestKey: z.string(),
          requestDigest: z.string().optional(),
        })
        .strict();

      let reservation: z.infer<typeof requestSchema> | null = null;

      try {
        reservation = requestSchema.parse(
          JSON.parse(await fs.readFile(requestFile, "utf8")),
        );
      } catch (error) {
        if (!hasCode(error, "ENOENT")) throw error;
      }

      const consumers = input.storage.consumerThreadIds ?? [];

      if (
        consumers.includes(input.ownerThreadId) ||
        new Set(consumers).size !== consumers.length
      )
        throw new Error(
          "Initial consumers must be unique chats other than the owner.",
        );

      if (reservation) {
        if (
          reservation.ownerThreadId !== input.ownerThreadId ||
          reservation.requestKey !== input.requestKey
        )
          throw new Error("The durable allocation request binding changed.");

        try {
          const manifest = await load(reservation.id);

          const requestDigest =
            reservation.requestDigest ??
            digest({
              hostId: manifest.hostId,
              ownerThreadId: manifest.ownerThreadId,
              projectId: manifest.projectId,
              requestKey: manifest.requestKey,
              purpose: manifest.purpose,
              disposition: manifest.disposition,
              storage: manifest.storage,
            });

          if (requestDigest !== digest(input))
            throw new Error(
              "The producer declaration changed. Inspect the existing allocation before retrying.",
            );

          if (manifest.phase.kind !== "allocated" || manifest.closeout !== null)
            throw new Error(
              "This producer has closed or changed its allocation. Inspect it and explicitly request reuse before writing.",
            );

          return project(manifest, installation);
        } catch (error) {
          if (hasCode(error, "ENOENT"))
            throw new Error(
              "This allocation request was interrupted before its ticket completed. Its reserved namespace remains held; this request will not create a duplicate or adopt existing files.",
            );
          throw error;
        }
      }

      for (const anchor of installation.anchors)
        if (
          !sameIdentity(await directoryIdentity(anchor.path), anchor.identity)
        )
          throw new Held(
            "path-identity",
            "The managed namespace identity changed.",
          );
      await checkWorkloadStorage(
        {
          directory: rootFor(installation),
          expectedBytes: input.storage.budgetBytes,
          minimumFreeBytes: input.storage.minimumFreeBytes,
        },
        assertStorageAdmission,
        home,
      );
      signal?.throwIfAborted();
      const id = randomUUID();
      const owner = path.join(rootFor(installation), input.ownerThreadId);
      const container = path.join(owner, id);

      const rollback = await reserveStorage(home, id, rootFor(installation), {
        ...input.storage,
        usageDirectory: container,
        baselineBytes: 0,
      });

      try {
        await atomicWrite(requestFile, {
          id,
          ownerThreadId: input.ownerThreadId,
          requestKey: input.requestKey,
          requestDigest: digest(input),
        });
        signal?.throwIfAborted();
        await fs.mkdir(owner, { recursive: true, mode: 0o700 });
        const ownerIdentity = await directoryIdentity(owner);
        await fs.mkdir(container, { mode: 0o700 });
        await fs.mkdir(path.join(container, "payload"), { mode: 0o700 });
        await options.fault?.("after-allocation-payload", id);
        signal?.throwIfAborted();

        const manifest: Manifest = {
          version: 1,
          id,
          hostId: input.hostId,
          ownerThreadId: input.ownerThreadId,
          projectId: input.projectId,
          requestKey: input.requestKey,
          purpose: input.purpose,
          disposition: input.disposition,
          storage: input.storage,
          closeout: null,
          createdAt: now(),
          revision: 1,
          ownerIdentity,
          payloadIdentity: await directoryIdentity(
            path.join(container, "payload"),
          ),
          containerIdentity: await directoryIdentity(container),
          phase: { kind: "allocated", capture: null },
          reason: null,
          hold: platformHold(),
          consumers: consumers.map((threadId) => ({
            threadId,
            releasedAt: null,
          })),
        };

        await save(manifest);

        return project(manifest, installation);
      } catch (error) {
        await rollback?.();
        throw error;
      }
    });
  }

  async function inspect({ id }: { id: string }, signal?: AbortSignal) {
    return serialize(async () => {
      const installation = await initialize();

      const manifest = await load(id);
      await inspectUnlocked(manifest, installation, signal);

      return project(manifest, installation);
    });
  }

  const inventoryCache = new Map<string, InventoryRecord>();
  let lastListErrors: ManagedInventoryError[] = [];

  async function inventoryIdentity(id: string) {
    const stat = await fs.lstat(manifestPath(id), { bigint: true });

    if (!stat.isFile() || stat.nlink !== 1n)
      throw new Error("Expected a physical allocation manifest.");

    return [
      stat.dev,
      stat.ino,
      stat.birthtimeNs,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
    ].join(":");
  }

  async function list(
    input: { id: string } | "recovery-preview" | null,
    signal?: AbortSignal,
  ) {
    const preview = input === "recovery-preview";

    if (preview && !(await statOrNull(stateRoot))) {
      lastListErrors = [];

      return [];
    }

    const installation = preview
      ? installationSchema.parse(
          JSON.parse(
            await fs.readFile(
              path.join(stateRoot, "installation.json"),
              "utf8",
            ),
          ),
        )
      : await initialize();

    signal?.throwIfAborted();

    let namespace: Promise<void> | undefined;

    const seenKeys = new Set<string>();

    async function inventory(id: string): Promise<ManagedAllocation | null> {
      if (preview) {
        signal?.throwIfAborted();
        const identity = await inventoryIdentity(id);
        const { manifest } = parseManifest(id, await readManifest(id));

        if (identity !== (await inventoryIdentity(id)))
          throw new Error(
            "The allocation manifest changed during recovery preview.",
          );
        const item = project(manifest, installation);

        if (!needsRecovery(item)) return null;

        try {
          await (namespace ??= validateNamespace(installation));
          await validateContainer(manifest, installation);

          if (
            !sameIdentity(
              await directoryIdentity(item.path),
              manifest.payloadIdentity,
            )
          )
            throw new Held("root-identity", "The allocation identity changed.");
        } catch (error) {
          item.hold = hasCode(error, "ENOENT")
            ? {
                code:
                  item.phase === "quarantined"
                    ? "quarantine-missing"
                    : "path-missing",
                message: "The allocation path could not be found.",
                at: now(),
              }
            : {
                code: "path-identity",
                message: "The allocation identity could not be verified.",
                at: now(),
              };
        }

        return item;
      }

      const identity = input === null ? await inventoryIdentity(id) : null;

      signal?.throwIfAborted();
      let record = inventoryCache.get(id);

      if (!record || identity === null || record.identity !== identity) {
        const raw = await readManifest(id);
        signal?.throwIfAborted();

        if (identity !== null && (await inventoryIdentity(id)) !== identity)
          throw new Error("The allocation manifest changed during inventory.");
        const fileDigest = createHash("sha256").update(raw).digest("hex");

        if (record?.digest !== fileDigest) {
          const { manifest, migrated } = parseManifest(id, raw);

          if (manifest.phase.kind === "removed") {
            await pruneManifest(id);

            return null;
          }

          if (
            input === null &&
            manifest.hold?.code === "path-missing" &&
            (await canPruneMissingPayload(
              manifest,
              installation,
              () => (namespace ??= validateNamespace(installation)),
            ))
          ) {
            await pruneManifest(id);

            return null;
          }

          let nextIdentity = identity;
          let nextDigest = fileDigest;

          if (migrated) {
            await writeCompactManifest(manifest);
            const compactedRaw = await readManifest(id);
            nextDigest = createHash("sha256")
              .update(compactedRaw)
              .digest("hex");
            nextIdentity = input === null ? await inventoryIdentity(id) : null;
          }

          const { ownerThreadId, ownerIdentity, containerIdentity } = manifest;
          const allocation = project(manifest, installation);

          if (
            allocation.snapshot !== null &&
            allocation.snapshot.allocatedBytes === undefined &&
            (allocation.phase === "approved" ||
              allocation.phase === "quarantined") &&
            allocation.snapshot.logicalBytes > 100 * 1024 * 1024
          ) {
            const measured = await measureAllocatedBytes(
              allocation.path,
              signal,
            );

            if (measured !== undefined)
              allocation.snapshot = {
                ...allocation.snapshot,
                allocatedBytes: measured,
              };
          }

          record = {
            identity: nextIdentity,
            digest: nextDigest,
            parents: { id, ownerThreadId, ownerIdentity, containerIdentity },
            allocation,
          };
        } else if (identity !== null) record.identity = identity;
        inventoryCache.set(id, record);
      }

      seenKeys.add(id);
      const manifest = record.parents;
      const item = structuredClone(record.allocation);

      if (item.phase === "removed") {
        await pruneManifest(id);

        return null;
      }

      if (item.phase !== "quarantined") return item;

      try {
        await (namespace ??= validateNamespace(installation));
        const { container } = paths(manifest, installation);

        try {
          await validateContainer(manifest, installation);
          const folder = await statOrNull(item.path);

          if (folder?.isDirectory() && !folder.isSymbolicLink()) return item;
          const entries = await fs.opendir(container);

          try {
            if (await entries.read())
              throw new Held(
                "path-identity",
                "The quarantine container has unexpected entries.",
              );
          } finally {
            await entries.close();
          }
        } catch (error) {
          if (!hasCode(error, "ENOENT")) throw error;
          await validateNamespace(installation);

          if (await statOrNull(container)) throw error;
        }

        item.hold = {
          code: "quarantine-missing",
          message:
            "The quarantine folder is missing. Its record is preserved and excluded from the quarantine budget.",
          at: now(),
        };
      } catch (error) {
        item.hold = {
          code: "quarantine-unverified",
          message:
            error instanceof Held
              ? error.message
              : "Omnyo could not verify the quarantine folder. Its bytes remain reserved.",
          at: now(),
        };
      }

      return item;
    }

    if (input !== null && input !== "recovery-preview") {
      try {
        const item = await inventory(input.id);

        return item === null ? [] : [item];
      } catch (error) {
        if (hasCode(error, "ENOENT")) return [];
        throw error;
      }
    }

    const result: ManagedAllocation[] = [];
    const errors: ManagedInventoryError[] = [];
    const deadline = Date.now() + 15_000;
    const directory = await fs.opendir(manifestsRoot);
    const page: string[] = [];
    let bytes = 0;

    function checkBudget() {
      signal?.throwIfAborted();

      if (Date.now() > deadline)
        throw new Error(
          "The complete allocation list exceeded its metadata bound; no partial list is returned. Individual allocation inspection remains available.",
        );
    }

    async function readPage() {
      checkBudget();

      const batch = await Promise.allSettled(
        page.map(async (id) => ({ id, item: await inventory(id) })),
      );

      for (const [index, outcome] of batch.entries()) {
        if (outcome.status === "rejected") {
          signal?.throwIfAborted();
          const id = page[index] ?? "unknown";

          errors.push({
            id,
            message:
              outcome.reason instanceof Error
                ? outcome.reason.message
                : String(outcome.reason),
          });

          if (!preview) inventoryCache.delete(id);
          continue;
        }

        const allocation = outcome.value.item;

        if (allocation === null) continue;
        bytes += Buffer.byteLength(JSON.stringify(allocation));

        if (bytes > 4 * 1024 * 1024)
          throw new Error(
            "The complete allocation list exceeded its response bound; no partial list is returned. Individual allocation inspection remains available.",
          );
        result.push(allocation);
      }

      checkBudget();
      page.length = 0;
    }

    for await (const entry of directory) {
      checkBudget();

      if (!entry.name.endsWith(".json")) continue;

      if (result.length + page.length >= 2000)
        throw new Error(
          "The complete allocation list exceeded its metadata bound.",
        );
      page.push(entry.name.slice(0, -5));

      if (page.length === 16) await readPage();
    }

    await readPage();
    checkBudget();
    lastListErrors = errors;

    if (!preview) {
      for (const cachedKey of inventoryCache.keys()) {
        if (!seenKeys.has(cachedKey)) inventoryCache.delete(cachedKey);
      }
    }

    return result.sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
  }

  async function fingerprint(
    target: string,
    scan: KeeperScan,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();

    if (
      path.resolve(target) !== target ||
      (await fs.realpath(target)) !== target
    )
      throw new Held(
        "keeper-unsafe",
        "Output verification requires physical paths without links.",
      );
    const before = await fs.lstat(target, { bigint: true });

    const fields = [
      target,
      String(before.ino),
      String(before.ctimeNs),
      String(before.size),
    ];

    scan.hashes = [];
    let sha256: string;
    let bytes: number;
    let members: Entry[];

    if (before.isFile()) {
      if (--scan.entriesLeft < 0)
        throw new Held("inspection-bound", "Too many output entries.");
      const expected = await entry(target, "", String(before.dev));

      if (expected.nlink !== "1" || !sameIdentity(identity(before), expected))
        throw new Held(
          "keeper-unsafe",
          "Output verification requires independent regular files.",
        );
      await hashKeeperFile(target, expected, scan, signal);
      members = [expected];
      sha256 = scan.hashes[0]!;
      bytes = Number(before.size);
    } else if (before.isDirectory()) {
      const volume = await directoryIdentity(target);
      const { entries, snapshot } = await capture(target, signal, scan);

      if (!entries[0] || !sameIdentity(entries[0], identity(before)))
        throw new Held(
          "keeper-changed",
          "A directory keeper changed during inspection.",
        );

      fields.push(
        digest([
          entries.map((item) => ({
            ...item,
            dev: volume.volumeId ?? item.dev,
          })),
          scan.hashes,
        ]),
      );
      sha256 = digest([
        entries.map((item) => [item.relative, item.kind]),
        scan.hashes,
      ]);
      bytes = snapshot.logicalBytes;
      members = entries;
    } else {
      throw new Held(
        "keeper-unsafe",
        "A retained output must be an existing physical file or directory.",
      );
    }

    const after = await fs.lstat(target, { bigint: true });

    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.ctimeNs !== after.ctimeNs ||
      (await fs.realpath(target)) !== target
    )
      throw new Held(
        "keeper-changed",
        "An output changed during verification.",
      );

    return { fields, sha256, bytes, directory: before.isDirectory(), members };
  }

  function outputMarker(
    manifest: Manifest,
    installation: Installation,
    target: string,
  ) {
    const disposable = path.dirname(rootFor(installation)).toLowerCase();
    const normalized = target.toLowerCase();
    const segments = target.split(path.sep);

    if (
      path.resolve(target) !== target ||
      normalized === disposable ||
      disposable.startsWith(path.join(normalized, path.sep)) ||
      normalized.startsWith(disposable + path.sep) ||
      segments.some((part) => part.toLowerCase().endsWith("--managed-cleanup"))
    )
      throw new Held(
        "keeper-unsafe",
        "Retained outputs must already live outside the disposable allocation and all managed scratch.",
      );

    const thread =
      segments.findIndex((part) => part.toLowerCase() === "thread-storage") + 1;

    if (thread === 0) return undefined;

    if (
      segments[thread] !== manifest.ownerThreadId ||
      segments
        .slice(thread + 1)
        .some((part) => part.toLowerCase() === "thread-storage")
    )
      throw new Held(
        "keeper-unsafe",
        "Thread outputs require the owner's storage-retention.json marker before release.",
      );

    return path.join(
      segments.slice(0, thread + 1).join(path.sep),
      "storage-retention.json",
    );
  }

  function scanBudget(): KeeperScan {
    return {
      started: Date.now(),
      entriesLeft: options.maxEntries ?? DEFAULT_KEEPER_MAX_ENTRIES,
      bytesLeft: 64 * 1024 ** 2,
      hashes: [],
    };
  }

  async function protectedMarker(marker: string) {
    const stats = await statOrNull(marker);

    return (
      stats?.isFile() &&
      stats.nlink === 1n &&
      (await fs.realpath(marker)) === marker
    );
  }

  function memberIds(entries: Entry[]) {
    return new Set(entries.map((member) => member.dev + ":" + member.ino));
  }

  function independent(ids: Set<string>, members: Entry[]) {
    if (members.some((member) => ids.has(member.dev + ":" + member.ino)))
      throw new Held(
        "keeper-unsafe",
        "Retained copies cannot alias scratch files.",
      );
  }

  function copyInventory(
    entries: Entry[],
    payload: string,
    sources: KeeperScan,
    signal?: AbortSignal,
  ) {
    const ids = memberIds(entries);

    return {
      ...outputInventory(entries, sensitive, (relative) =>
        fingerprint(path.join(payload, relative), sources, signal),
      ),
      assertIndependent: (members: Entry[]) => independent(ids, members),
    };
  }

  async function readEvidence(input: Exact, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const identityBefore = await inventoryIdentity(input.id);
    const { manifest } = parseManifest(input.id, await readManifest(input.id));
    exact(manifest, input);

    const file = path.join(stateRoot, "installation.json");
    const stat = await fs.lstat(file, { bigint: true });

    if (!stat.isFile() || stat.nlink !== 1n)
      throw new Error("The installation record must be a physical file.");

    const installation = installationSchema.parse(
      JSON.parse(await fs.readFile(file, "utf8")),
    );

    return { identityBefore, manifest, installation };
  }

  async function investigateUnlocked(
    input: Exact,
    signal?: AbortSignal,
  ): Promise<ManagedEvidence> {
    const { identityBefore, manifest, installation } = await readEvidence(
      input,
      signal,
    );

    const outputs = manifest.closeout?.retainedOutputs ?? [];

    const declared = new Set([
      ...outputs.map((output) => output.path),
      ...(manifest.storage?.expectedOutputs ?? []),
    ]);

    const result: ManagedEvidence = {
      checkedAt: now(),
      declared: declared.size,
      matched: 0,
      unaccounted: 0,
      unsafeEntries: 0,
      receipt: "unknown",
      protection: "unknown",
      integrity: "unavailable",
      snapshotMatches: false,
      idle: false,
    };

    const payload = currentPath(manifest, installation);

    try {
      const observed = await fresh(
        manifest,
        installation,
        signal,
        payload,
        true,
      );

      assertDeclaration(manifest, observed);
      result.snapshotMatches = matchesStoredCapture(manifest, observed);

      const inspection = await inspectProcesses(payload, signal);
      result.idle = inspection.kind === "idle";
      const destinations = scanBudget();
      const sources = { ...destinations };

      const inventory = copyInventory(
        observed.entries,
        payload,
        sources,
        signal,
      );

      result.unsafeEntries = inventory.unsafeEntries;
      result.unaccounted = inventory.unaccounted();
      const identities: string[][] = [];
      const prior = manifest.outputVerification?.outputs;
      const byPath = new Map(prior?.map((record) => [record.path, record]));

      let allRecorded =
        prior?.length === declared.size && byPath.size === declared.size;

      let changed = false;
      let missing = false;
      let protectedOutputs = true;

      for (const target of declared) {
        signal?.throwIfAborted();
        const marker = outputMarker(manifest, installation, target);
        const previous = byPath.get(target);

        const source = outputs.find(
          (output) => output.path === target,
        )?.sourceRelativePath;

        if (marker && !(await protectedMarker(marker))) {
          protectedOutputs = false;
          result.protection = "missing";
        }

        try {
          const keeper = await fingerprint(target, destinations, signal);
          inventory.assertIndependent(keeper.members);
          identities.push(keeper.fields);

          if (!previous) allRecorded = false;
          else if (
            previous.sha256 !== keeper.sha256 ||
            previous.sourceRelativePath !== source
          ) {
            changed = true;
            continue;
          }

          if (source !== undefined) {
            if (await inventory.mapped(source, keeper)) result.matched++;
            else changed = true;
          } else if (
            previous
              ? keeper.bytes > 0
              : (await inventory.historical(keeper)).kind !== "missing"
          )
            result.matched++;
        } catch (error) {
          signal?.throwIfAborted();

          if (!hasCode(error, "ENOENT")) throw error;
          missing = true;
        }
      }

      if (protectedOutputs) result.protection = "protected";
      result.unaccounted = inventory.unaccounted();

      const sameReceipt = manifest.keeperDigest === digest(identities);

      result.receipt =
        missing || manifest.keeperDigest === undefined
          ? "missing"
          : changed
            ? "different"
            : sameReceipt
              ? "match"
              : allRecorded && declared.size > 0
                ? "metadata-only"
                : "different";

      result.integrity = changed
        ? "changed"
        : result.matched === declared.size && !result.unsafeEntries
          ? "complete"
          : "incomplete";

      if (result.snapshotMatches) {
        const current = await fresh(
          manifest,
          installation,
          signal,
          payload,
          true,
        );

        result.snapshotMatches =
          current.snapshot.digest === observed.snapshot.digest;
      }
    } catch (error) {
      signal?.throwIfAborted();

      if (
        error instanceof Held &&
        [
          "keeper-unsafe",
          "special-file",
          "repository",
          "mount-boundary",
          "retention-receipt",
        ].includes(error.code)
      )
        result.unsafeEntries++;
      result.integrity =
        error instanceof Held &&
        ["snapshot-changed", "keeper-changed", "root-identity"].includes(
          error.code,
        )
          ? "changed"
          : "unavailable";
      result.snapshotMatches = false;
    }

    signal?.throwIfAborted();

    if (identityBefore !== (await inventoryIdentity(input.id)))
      throw new Error("The allocation changed during investigation.");

    return result;
  }

  async function verifyOutputs(
    manifest: Manifest,
    installation: Installation,
    closeout: ManagedAllocation["closeout"],
    signal?: AbortSignal,
    {
      checks,
      legacyEntries,
    }: { checks?: CopyChecks; legacyEntries?: Entry[] } = {},
  ) {
    const outputs = closeout?.retainedOutputs ?? [];

    const required = [
      ...(manifest.storage?.expectedOutputs ?? []),
      ...(manifest.closeout?.retainedOutputs.map((output) => output.path) ??
        []),
    ];

    const paths = new Set(outputs.map((output) => output.path));

    if (
      paths.size !== outputs.length ||
      required.some((expected) => !paths.has(expected))
    )
      throw new Held(
        "keeper-missing",
        "The producer must account for every declared retained output exactly once.",
      );

    const identities: string[][] = [];
    const verified: NonNullable<Manifest["outputVerification"]>["outputs"] = [];

    const destinations = scanBudget();
    const sources = { ...destinations };
    const payload = currentPath(manifest, installation);

    const inventory =
      legacyEntries && copyInventory(legacyEntries, payload, sources, signal);

    if (inventory?.unsafeEntries)
      throw new Held(
        "keeper-unsafe",
        "Unsafe scratch entries prevent receipt recovery.",
      );

    for (const output of outputs) {
      const target = output.path;
      let source = output.sourceRelativePath;

      try {
        const marker = outputMarker(manifest, installation, target);

        if (marker && !(await protectedMarker(marker)))
          throw new Held(
            "keeper-unsafe",
            "Thread outputs require the owner's storage-retention.json marker before release.",
          );

        const keeper = await fingerprint(target, destinations, signal);
        identities.push(keeper.fields);

        if (inventory) {
          inventory.assertIndependent(keeper.members);
          const match = await inventory.historical(keeper);

          if (match.kind !== "unique")
            throw new Held(
              "keeper-unproven",
              "Each retained output requires one unique nonempty byte-identical scratch source.",
            );
          source = match.sourceRelativePath;
        } else if (source !== undefined) {
          const original = await fingerprint(
            path.join(payload, source),
            sources,
            signal,
          );

          independent(memberIds(original.members), keeper.members);

          if (
            original.directory !== keeper.directory ||
            original.bytes === 0 ||
            original.sha256 !== keeper.sha256
          )
            throw new Held(
              "keeper-mismatch",
              "The source and retained output must be nonempty and byte-identical.",
            );

          if (checks)
            for (const expected of keeper.members) {
              const relative = path.join(source, expected.relative);
              const current = checks.get(relative) ?? [];
              current.push({
                target: path.join(target, expected.relative),
                expected,
                marker,
              });
              checks.set(relative, current);
            }
        }

        verified.push({
          path: target,
          ...(source === undefined ? {} : { sourceRelativePath: source }),
          sha256: keeper.sha256,
        });
      } catch (error) {
        if (hasCode(error, "ENOENT"))
          throw new Held(
            "keeper-missing",
            "A retained output or its declared source is missing.",
          );
        throw error;
      }
    }

    const result = digest(identities);

    if (
      manifest.closeout === null &&
      manifest.keeperDigest !== undefined &&
      manifest.keeperDigest !== digest([]) &&
      manifest.keeperDigest !== result &&
      manifest.keeperDigest !==
        digest(identities.map((fields) => fields.slice(0, 4)))
    )
      throw new Held(
        "keeper-receipt-missing",
        "The prior keeper receipt is missing. Restore the original retained outputs with an explicit producer closeout.",
      );

    return { identity: result, outputs: verified };
  }

  async function assertKeepers(
    manifest: Manifest,
    installation: Installation,
    signal?: AbortSignal,
    checks?: CopyChecks,
    allowLegacyOverride = false,
  ) {
    const current = await verifyOutputs(
      manifest,
      installation,
      manifest.closeout,
      signal,
      { checks },
    );

    if (allowLegacyOverride && manifest.outputVerification === undefined)
      return current;

    if (
      (manifest.keeperDigest ?? digest([])) !== current.identity ||
      digest(manifest.outputVerification?.outputs ?? []) !==
        digest(current.outputs)
    )
      throw new Held(
        "keeper-changed",
        "An output changed or lacks a content receipt. A fresh producer closeout is required.",
      );

    return current;
  }

  function snapshotKeeperMetadata(manifest: Manifest) {
    return {
      keeperDigest: manifest.keeperDigest,
      outputVerification: manifest.outputVerification,
    };
  }

  function restoreKeeperMetadata(
    manifest: Manifest,
    before: ReturnType<typeof snapshotKeeperMetadata>,
  ) {
    if (before.keeperDigest === undefined) delete manifest.keeperDigest;
    else manifest.keeperDigest = before.keeperDigest;

    if (before.outputVerification === undefined)
      delete manifest.outputVerification;
    else manifest.outputVerification = before.outputVerification;
  }

  async function ownerDecision(raw: ManagedHostDecision, signal?: AbortSignal) {
    const input = managedHostDecisionSchema.parse(raw);

    return serialize(async () => {
      const installation = await initialize();
      const manifest = await load(input.id);
      exact(manifest, input);
      signal?.throwIfAborted();

      if (manifest.phase.kind === "removed")
        throw new Error("The allocation has already been removed.");
      const decision = input.decision;

      if (
        decision.action !== "consumer-release" &&
        input.actorThreadId !== manifest.ownerThreadId
      )
        throw new Error(
          "Only the trusted allocation owner can make this decision.",
        );

      if (decision.action === "verify-outputs") {
        if (manifest.phase.kind.endsWith("-intent") || !input.snapshotDigest)
          throw new Error(
            "Inspect a stable allocation before verifying its outputs.",
          );
        const observed = await fresh(manifest, installation, signal);

        if (!matchesStoredCapture(manifest, observed))
          throw new Error(
            "The allocation changed. Inspect it again before verification.",
          );

        if (
          !decision.closeout.retainedOutputs.length ||
          decision.closeout.retainedOutputs.some(
            (output) => !output.sourceRelativePath,
          )
        )
          throw new Error(
            "Map every retained output to a scratch source before verifying copies.",
          );

        const result = await verifyOutputs(
          manifest,
          installation,
          decision.closeout,
          signal,
        );

        return {
          ...project(manifest, installation),
          outputPreview: {
            version: 1 as const,
            verifiedAt: now(),
            outputs: result.outputs,
          },
        };
      }

      if (decision.action === "consumer-release") {
        const consumer = manifest.consumers.find(
          (value) => value.threadId === input.actorThreadId,
        );

        if (!consumer)
          throw new Error("The trusted actor is not a declared consumer.");
        consumer.releasedAt = now();
      } else if (decision.action === "consumer-register") {
        if (decision.consumerThreadId === manifest.ownerThreadId)
          throw new Error("The owner cannot register itself as a consumer.");

        const consumer = manifest.consumers.find(
          (value) => value.threadId === decision.consumerThreadId,
        );

        if (consumer) consumer.releasedAt = null;
        else
          manifest.consumers.push({
            threadId: decision.consumerThreadId,
            releasedAt: null,
          });

        if (manifest.phase.kind !== "allocated")
          revoke(manifest, undefined, decision.action);
      } else if (decision.action === "budget-extend") {
        if (manifest.storage === null)
          throw new Error(
            "A missing legacy storage declaration cannot be replaced with an inferred budget.",
          );

        if (decision.budgetBytes <= manifest.storage.budgetBytes)
          throw new Error(
            "A budget extension must increase the existing finite budget.",
          );
        await checkWorkloadStorage(
          {
            directory: currentPath(manifest, installation),
            expectedBytes: decision.budgetBytes - manifest.storage.budgetBytes,
            minimumFreeBytes: manifest.storage.minimumFreeBytes,
          },
          assertStorageAdmission,
          home,
        );
        signal?.throwIfAborted();
        manifest.storage.budgetBytes = decision.budgetBytes;
        revoke(manifest, undefined, decision.action);
        manifest.reason = decision.reason;
      } else if (
        decision.action === "keep" ||
        decision.action === "reuse" ||
        decision.action === "owner-unarchived"
      ) {
        if (decision.action !== "reuse" || manifest.phase.kind !== "allocated")
          revoke(
            manifest,
            undefined,
            decision.action === "owner-unarchived"
              ? (decision.cause ?? decision.action)
              : decision.action,
          );

        if (decision.action === "keep")
          manifest.disposition = "keep-until-released";
        manifest.reason =
          "reason" in decision
            ? decision.reason
            : "The owner resumed or its lifecycle could not be verified. The prior cleanup grant is revoked.";
      } else {
        if (
          decision.action === "owner-ended" &&
          manifest.disposition !== "disposable-when-owner-ends"
        )
          throw new Error(
            "This allocation was intentionally kept until a native owner release.",
          );

        if (manifest.phase.kind.endsWith("-intent"))
          throw new Error(
            "Reconcile the interrupted physical transition before granting release.",
          );
        let heldDeterministically = false;
        const authority = phaseAuthority(manifest);

        const retry =
          decision.action === "owner-ended" ? decision.retry : undefined;

        if (
          retry &&
          (manifest.hostId !== retry.hostId ||
            manifest.projectId !== retry.projectId ||
            (retry.replacesProducer === undefined
              ? authority.grant !== null
              : authority.grant?.kind !== "native-release" ||
                authority.grant.producer?.binding !== retry.replacesProducer))
        )
          throw new Error("The pending owner-end allocation or grant changed.");

        const inspected = retry
          ? await inspectUnlocked(manifest, installation, signal)
          : undefined;

        if (inspected === null || manifest.revision !== input.revision)
          return project(manifest, installation);

        const recovery =
          (decision.action === "release" ||
            !!manifest.closeout?.retainedOutputs.length) &&
          (manifest.phase.kind === "kept" ||
            (manifest.phase.kind === "quarantined" && !authority.grant) ||
            authority.grant?.recovery === true);

        try {
          const observed =
            inspected ?? (await fresh(manifest, installation, signal));

          assertDeclaration(manifest, observed);

          if (decision.action === "release") {
            if (
              decision.producer &&
              decision.producer.revision !== input.revision
            )
              throw new Error(
                "The producer closeout belongs to a different allocation revision.",
              );

            const verification = await verifyOutputs(
              manifest,
              installation,
              decision.closeout,
              signal,
            );

            for (const output of verification.outputs) {
              const prior = manifest.outputVerification?.outputs.find(
                (entry) => entry.path === output.path,
              );

              if (
                !output.sourceRelativePath &&
                (prior?.sourceRelativePath ||
                  (recovery && prior?.sha256 !== output.sha256))
              )
                throw new Held(
                  "keeper-unproven",
                  "Recovery requires a sourceRelativePath for each unverified or previously copied output.",
                );
            }

            if (recovery) assertConsumers(manifest, []);
            manifest.keeperDigest = verification.identity;
            manifest.outputVerification = {
              version: 1,
              verifiedAt: now(),
              outputs: verification.outputs,
            };
            manifest.closeout = decision.closeout;
          } else if (manifest.storage?.expectedOutputs?.length) {
            throw new Error(
              "Declared output keepers require explicit producer closeout.",
            );
          } else {
            await assertKeepers(manifest, installation, signal);
          }

          if (!matchesStoredCapture(manifest, observed))
            throw new Error(
              "The allocation changed; inspect it before granting release.",
            );

          const grant = {
            kind:
              decision.action === "release" ? "native-release" : "owner-ended",
            at: now(),
            ...(recovery ? { recovery: true as const } : {}),
            ...(decision.action === "release" &&
            decision.producer &&
            decision.continuity
              ? { continuity: decision.continuity }
              : {}),
            ...(decision.action === "release" && decision.producer
              ? { producer: decision.producer }
              : {}),
          } satisfies z.infer<typeof managedGrantSchema>;

          if (manifest.phase.kind === "quarantined")
            manifest.phase = {
              ...manifest.phase,
              ...(recovery
                ? {
                    quarantinedAt: Math.max(
                      now(),
                      manifest.phase.quarantinedAt,
                    ),
                  }
                : {}),
              capture: toCompactCapture(observed),
              authority: { kind: "granted", grant, reviewedAt: null },
            };
          else
            manifest.phase = {
              kind: "proposed",
              capture: toCompactCapture(observed),
              grant,
            };
          manifest.reason =
            "reason" in decision
              ? decision.reason
              : "The disposable allocation owner ended authoritatively.";
        } catch (error) {
          if (
            decision.action === "owner-ended" &&
            error instanceof Held &&
            error.code === "inspection-bound" &&
            !signal?.aborted
          ) {
            hold(manifest, error);
            await save(manifest);

            return project(manifest, installation);
          }

          if (
            decision.action === "owner-ended" &&
            !signal?.aborted &&
            (hasCode(error, "ENOENT") ||
              (error instanceof Held &&
                [
                  "keeper-missing",
                  "keeper-changed",
                  "keeper-unsafe",
                  "storage-budget-exceeded",
                  "storage-declaration-unknown",
                  "root-identity",
                  "path-identity",
                  "repository",
                  "retention-receipt",
                  "mount-boundary",
                  "special-file",
                  "snapshot-changed",
                ].includes(error.code)))
          ) {
            hold(manifest, error);
            heldDeterministically = true;
          } else {
            throw error;
          }
        }

        manifest.revision++;

        if (!heldDeterministically) {
          manifest.hold = platformHold();
          delete manifest.revocation;
          delete manifest.suspension;
        }
      }

      if (
        decision.action === "keep" ||
        decision.action === "reuse" ||
        decision.action === "owner-unarchived" ||
        decision.action === "consumer-release" ||
        decision.action === "consumer-register" ||
        decision.action === "budget-extend"
      ) {
        manifest.revision++;
        manifest.hold = platformHold();
      }

      const beginsWork =
        decision.action === "budget-extend" ||
        decision.action === "reuse" ||
        decision.action === "consumer-register";

      const existingBytes = phaseCapture(manifest)?.snapshot.logicalBytes ?? 0;

      const remainingBudgetBytes =
        manifest.storage === null
          ? 0
          : Math.max(1, manifest.storage.budgetBytes - existingBytes);

      const container = path.join(
        rootFor(installation),
        manifest.ownerThreadId,
        manifest.id,
      );

      const rollback =
        beginsWork && manifest.storage
          ? await reserveStorage(home, manifest.id, rootFor(installation), {
              ...manifest.storage,
              budgetBytes: remainingBudgetBytes,
              usageDirectory: container,
              baselineBytes: existingBytes,
            })
          : null;

      try {
        await save(manifest);
      } catch (error) {
        await rollback?.();
        throw error;
      }

      const idleKept =
        decision.action === "keep" &&
        manifest.consumers.every((c) => c.releasedAt !== null);

      if (
        idleKept ||
        (phaseAuthority(manifest).grant !== null &&
          manifest.consumers.every((c) => c.releasedAt !== null))
      )
        await finishReservation(home, manifest.id);

      return project(manifest, installation);
    });
  }

  async function receiptEvidence(input: Exact, signal?: AbortSignal) {
    const { identityBefore, manifest, installation } = await readEvidence(
      input,
      signal,
    );

    const { grant, reviewedAt } = phaseAuthority(manifest);
    const { closeout } = manifest;

    if (
      manifest.phase.kind !== "approved" ||
      !input.snapshotDigest ||
      reviewedAt === null ||
      !grant ||
      grant.recovery ||
      grant.kind === "admin-override" ||
      (grant.kind === "native-release"
        ? !grant.producer || grant.producer.revision >= manifest.revision
        : manifest.disposition !== "disposable-when-owner-ends" ||
          grant.producer ||
          grant.continuity) ||
      manifest.hold !== null ||
      manifest.revocation ||
      manifest.suspension ||
      manifest.outputVerification ||
      !manifest.keeperDigest ||
      closeout?.outcome !== "success" ||
      !closeout.retainedOutputs.length ||
      closeout.retainedOutputs.some((output) => output.sourceRelativePath)
    )
      throw new Error(
        "Receipt repair requires an approved legacy release with unverified outputs.",
      );

    assertConsumers(manifest, []);
    const payload = currentPath(manifest, installation);
    const observed = await fresh(manifest, installation, signal, payload, true);
    assertDeclaration(manifest, observed);

    if (!matchesStoredCapture(manifest, observed))
      throw new Error("The approved allocation snapshot changed.");

    await assertIdle(payload, signal);

    const verified = await verifyOutputs(
      manifest,
      installation,
      closeout,
      signal,
      {
        legacyEntries: observed.entries,
      },
    );

    if (verified.identity !== manifest.keeperDigest)
      throw new Error(
        "The retained output identities differ from the approved receipt.",
      );

    const current = await fresh(manifest, installation, signal, payload, true);

    if (
      current.snapshot.digest !== observed.snapshot.digest ||
      identityBefore !== (await inventoryIdentity(input.id))
    )
      throw new Error("The allocation changed during receipt verification.");
    signal?.throwIfAborted();

    const preview = managedReceiptPreviewSchema.parse({
      allocation: project(manifest, installation),
      digest: digest([manifest, verified]),
      outputs: verified.outputs,
    });

    return {
      manifest,
      installation,
      preview,
      grant,
      capture: manifest.phase.capture,
      identityBefore,
      closeout,
    };
  }

  async function repairReceipt(
    input: Exact & { previewDigest: string },
    signal?: AbortSignal,
  ) {
    return serialize(async () => {
      const {
        manifest,
        installation,
        preview,
        grant,
        capture,
        identityBefore,
        closeout,
      } = await receiptEvidence(input, signal);

      if (preview.digest !== input.previewDigest)
        throw new Error(
          "The receipt preview changed. Preview the allocation again.",
        );

      manifest.closeout = {
        ...closeout,
        retainedOutputs: closeout.retainedOutputs.map((output, index) => ({
          ...output,
          sourceRelativePath: preview.outputs[index]!.sourceRelativePath,
        })),
      };
      manifest.outputVerification = {
        version: 1,
        verifiedAt: now(),
        outputs: preview.outputs,
      };
      manifest.phase = {
        kind: "proposed",
        capture,
        grant: { ...grant, recovery: true },
      };
      await assertIdle(currentPath(manifest, installation), signal);
      await assertKeepers(manifest, installation, signal);

      if (identityBefore !== (await inventoryIdentity(input.id)))
        throw new Error("The allocation changed before receipt repair.");
      manifest.revision++;
      signal?.throwIfAborted();
      await save(manifest);

      return project(manifest, installation);
    });
  }

  async function reinstate(
    input: Exact & { continuity: z.infer<typeof continuitySchema> },
    signal?: AbortSignal,
  ) {
    return serialize(async () => {
      const installation = await initialize();
      const manifest = await load(input.id);
      exact(manifest, input);
      const saved = manifest.suspension;
      const prior = saved?.grant;
      const proof = prior?.continuity;

      if (
        !saved ||
        !prior ||
        saved.revision !== input.revision ||
        !input.snapshotDigest ||
        manifest.revocation?.reason !== "owner-ack-missing" ||
        !manifest.revocation.suspended ||
        !proof ||
        proof.epoch !== input.continuity.epoch ||
        proof.sequence !== input.continuity.sequence ||
        proof.unarchiveRevision !== input.continuity.unarchiveRevision ||
        digest(proof) !== digest(manifest.revocation.suspended) ||
        prior.kind !== "native-release" ||
        prior.recovery ||
        !prior.producer ||
        manifest.disposition !== "disposable-when-owner-ends" ||
        manifest.hold !== null ||
        phaseAuthority(manifest).grant !== null ||
        (manifest.phase.kind !== "kept" &&
          manifest.phase.kind !== "quarantined") ||
        saved.binding !== suspensionBinding(manifest, prior)
      )
        throw new Error("The original native release cannot be proven.");

      assertConsumers(manifest, []);

      if (!completeProof(await investigateUnlocked(input, signal)))
        throw new Error("Current output and file evidence is incomplete.");
      const observed = await fresh(manifest, installation, signal);
      assertDeclaration(manifest, observed);

      if (!matchesStoredCapture(manifest, observed))
        throw new Error("The original allocation snapshot changed.");
      await assertKeepers(manifest, installation, signal);
      await assertIdle(currentPath(manifest, installation), signal);
      const at = now();
      const grant = { ...prior, recovery: true as const, at };

      manifest.phase =
        manifest.phase.kind === "quarantined"
          ? {
              ...manifest.phase,
              quarantinedAt: Math.max(at, manifest.phase.quarantinedAt),
              authority: { kind: "granted", grant, reviewedAt: null },
            }
          : { kind: "proposed", capture: toCompactCapture(observed), grant };
      manifest.revision++;
      manifest.reason =
        "Recovered the original owner release after a missing acknowledgment. Explicit review is required.";
      delete manifest.suspension;
      delete manifest.revocation;
      signal?.throwIfAborted();
      await save(manifest);

      return project(manifest, installation);
    });
  }

  async function review(
    input: Exact & { override?: boolean },
    signal?: AbortSignal,
  ) {
    return serialize(async () => {
      const installation = await initialize();
      const manifest = await load(input.id);
      exact(manifest, input);

      const isOverride = input.override === true;

      if (
        isOverride
          ? ![
              "allocated",
              "kept",
              "proposed",
              "approved",
              "quarantined",
            ].includes(manifest.phase.kind)
          : manifest.phase.kind !== "proposed" &&
            manifest.phase.kind !== "quarantined"
      )
        throw new Error(
          isOverride
            ? "Admin override requires an active or quarantined allocation."
            : "Review requires a current native owner release proposal.",
        );
      const authority = phaseAuthority(manifest);

      if (!isOverride && authority.grant === null)
        throw new Error("Review cannot replace a missing native owner grant.");
      const beforeKeepers = snapshotKeeperMetadata(manifest);
      let observed: Capture;

      try {
        observed = await fresh(manifest, installation, signal);

        if (!isOverride) {
          assertDeclaration(manifest, observed);
          await assertKeepers(manifest, installation, signal);

          if (!matchesStoredCapture(manifest, observed))
            throw new Held(
              "snapshot-changed",
              "The allocation changed; its release must be renewed.",
            );
        } else if (manifest.closeout?.retainedOutputs.length) {
          const verified = await assertKeepers(
            manifest,
            installation,
            signal,
            undefined,
            true,
          );

          if (manifest.outputVerification === undefined) {
            manifest.keeperDigest = verified.identity;
            manifest.outputVerification = {
              version: 1,
              verifiedAt: now(),
              outputs: verified.outputs,
            };
          }
        }
      } catch (error) {
        signal?.throwIfAborted();

        if (!(error instanceof Held) && !hasCode(error, "ENOENT")) throw error;
        restoreKeeperMetadata(manifest, beforeKeepers);
        hold(manifest, error);
        await save(manifest);

        return project(manifest, installation);
      }

      signal?.throwIfAborted();

      const grant = isOverride
        ? ({ kind: "admin-override", at: now() } as const)
        : authority.grant!;

      const reviewed = {
        kind: "granted",
        grant,
        reviewedAt: now(),
      } satisfies z.infer<typeof authoritySchema>;

      const compact = toCompactCapture(observed);

      manifest.phase =
        manifest.phase.kind === "quarantined"
          ? { ...manifest.phase, capture: compact, authority: reviewed }
          : { kind: "approved", capture: compact, authority: reviewed };
      manifest.revision++;
      manifest.hold = platformHold();
      await save(manifest);

      return project(manifest, installation);
    });
  }

  async function assertUnlinkParents(
    manifest: Manifest,
    installation: Installation,
    target: string,
    entriesByRelative: ReadonlyMap<string, Entry>,
    relative: string,
  ) {
    await validateParents(manifest, installation);

    const ancestors = [
      "",
      ...relative
        .split(path.sep)
        .slice(0, -1)
        .map((_, index, array) => array.slice(0, index + 1).join(path.sep)),
    ];

    for (const ancestor of ancestors) {
      const expected = entriesByRelative.get(ancestor);

      if (!expected || expected.kind !== "directory")
        throw new Held(
          "path-identity",
          "A purge ancestor was not in the admitted snapshot.",
        );

      const actual = await fs.lstat(
        ancestor ? path.join(target, ancestor) : target,
        { bigint: true },
      );

      if (
        !actual.isDirectory() ||
        actual.isSymbolicLink() ||
        !sameIdentity(identity(actual), expected)
      )
        throw new Held("path-identity", "A purge ancestor changed identity.");
    }
  }

  async function transition(raw: ManagedHostTransition, signal?: AbortSignal) {
    const input = managedHostTransitionSchema.parse(raw);

    return serialize(async () => {
      const installation = await initialize();
      const manifest = await load(input.id);
      exact(manifest, input);

      if (manifest.phase.kind === "removed")
        return project(manifest, installation);

      const isOverride = input.override === true;

      const resumingPartialPurge =
        isOverride &&
        input.action === "purge" &&
        manifest.phase.kind === "purge-intent";

      if (manifest.phase.kind.endsWith("-intent") && !resumingPartialPurge)
        throw new Error(
          "The interrupted physical transition must be reconciled; it cannot be replayed.",
        );

      const beforeKeepers = snapshotKeeperMetadata(manifest);
      let savedTransitionIntent = false;

      try {
        await validateParents(manifest, installation);
        const current = paths(manifest, installation);

        if (
          isOverride &&
          input.action === "purge" &&
          manifest.phase.kind === "purge-intent"
        ) {
          const payload = await statOrNull(current.payload);
          const quarantined = await statOrNull(current.quarantine);

          if (payload)
            throw new Held(
              "ambiguous-transition",
              "The interrupted transition has ambiguous physical paths; no effect will be replayed.",
            );

          if (!quarantined) {
            manifest.phase = {
              kind: "removed",
              removedLogicalBytes: manifest.phase.capture.snapshot.logicalBytes,
              removedAt: now(),
            };
            manifest.revision++;
            manifest.hold = platformHold();
            manifest.reason =
              "Interrupted permanent removal had no remaining bytes; finalized.";
            await save(manifest);

            return project(manifest, installation);
          }
        }

        const observed = await fresh(manifest, installation, signal);
        const compactObserved = toCompactCapture(observed);

        if (!isOverride && !matchesStoredCapture(manifest, observed))
          throw new Held(
            "snapshot-changed",
            "The allocation changed; its cleanup grant must be renewed.",
          );

        if (input.action === "restore") {
          if (manifest.phase.kind !== "quarantined")
            throw new Held(
              "phase",
              "Only a quarantined allocation can be restored.",
            );

          if (await statOrNull(current.payload))
            throw new Held(
              "restore-collision",
              "The original allocation path already exists; restore never overwrites it.",
            );
          await assertIdle(current.quarantine, signal);
          manifest.phase = {
            kind: "restore-intent",
            capture: compactObserved,
            quarantinedAt: manifest.phase.quarantinedAt,
            intentAt: now(),
          };
          manifest.revision++;
          manifest.hold = platformHold();
          await save(manifest);
          await options.fault?.("after-intent", manifest.id);
          signal?.throwIfAborted();
          await validateParents(manifest, installation);

          if (await statOrNull(current.payload))
            throw new Held(
              "restore-collision",
              "The original allocation path already exists; restore never overwrites it.",
            );
          const latest = await capture(current.quarantine, signal);

          if (latest.snapshot.digest !== observed.snapshot.digest)
            throw new Held(
              "snapshot-changed",
              "The quarantined allocation changed before restore.",
            );
          await assertNoMounts(current.quarantine, signal);
          await fs.rename(current.quarantine, current.payload);
          await syncDirectory(current.container);
          await options.fault?.("after-rename", manifest.id);
          const restored = await capture(current.payload, signal);

          if (!sameAfterRename(observed.entries, restored.entries))
            throw new Held(
              "snapshot-changed",
              "The allocation changed during restore; its bytes remain held.",
            );
          manifest.phase = {
            kind: "kept",
            capture: toCompactCapture(restored),
          };
          manifest.reason =
            "The allocation was restored; prior cleanup permission is revoked.";
          manifest.revocation = { at: now(), reason: "restored" };
        } else {
          if (!isOverride) {
            assertDeclaration(manifest, observed);
            assertConsumers(manifest, input.settledConsumerThreadIds);
          }

          const authority = phaseAuthority(manifest);

          if (
            !isOverride &&
            (authority.grant === null || authority.reviewedAt === null)
          )
            throw new Held(
              "owner-grant",
              "Physical cleanup requires a current native owner grant and administrative review.",
            );
          await assertIdle(currentPath(manifest, installation), signal);

          if (!isOverride || manifest.closeout?.retainedOutputs.length) {
            const verified = await assertKeepers(
              manifest,
              installation,
              signal,
              undefined,
              isOverride,
            );

            if (
              isOverride &&
              manifest.outputVerification === undefined &&
              manifest.closeout?.retainedOutputs.length
            ) {
              manifest.keeperDigest = verified.identity;
              manifest.outputVerification = {
                version: 1,
                verifiedAt: now(),
                outputs: verified.outputs,
              };
            }
          }

          const beforeIntent = manifest.phase;

          const recheckBeforeMutation = async (checks?: CopyChecks) => {
            if (isOverride && !manifest.closeout?.retainedOutputs.length)
              return;

            try {
              await assertKeepers(manifest, installation, signal, checks);
            } catch (error) {
              manifest.phase = beforeIntent;
              restoreKeeperMetadata(manifest, beforeKeepers);
              throw error;
            }
          };

          const effectiveGrant =
            isOverride && authority.grant === null
              ? ({ kind: "admin-override", at: now() } as const)
              : (authority.grant ?? {
                  kind: "admin-override" as const,
                  at: now(),
                });

          const effectiveReviewedAt =
            authority.reviewedAt ?? (isOverride ? now() : null);

          if (input.action === "quarantine") {
            if (manifest.phase.kind !== "approved")
              throw new Held(
                "phase",
                "Only an approved allocation can enter quarantine.",
              );

            if (await statOrNull(current.quarantine))
              throw new Held(
                "quarantine-collision",
                "The quarantine path is already occupied.",
              );

            const granted = {
              kind: "granted",
              grant: effectiveGrant,
              reviewedAt: effectiveReviewedAt,
            } satisfies z.infer<typeof authoritySchema>;

            manifest.phase = {
              kind: "quarantine-intent",
              capture: compactObserved,
              authority: granted,
              intentAt: now(),
            };
            manifest.revision++;
            manifest.hold = platformHold();
            await save(manifest);
            savedTransitionIntent = true;
            await options.fault?.("after-intent", manifest.id);
            signal?.throwIfAborted();
            await validateParents(manifest, installation);
            const latest = await capture(current.payload, signal);

            if (latest.snapshot.digest !== observed.snapshot.digest)
              throw new Held(
                "snapshot-changed",
                "The allocation changed before quarantine.",
              );

            if (await statOrNull(current.quarantine))
              throw new Held(
                "quarantine-collision",
                "The quarantine path is already occupied.",
              );
            await recheckBeforeMutation();
            await assertNoMounts(current.payload, signal);
            await fs.rename(current.payload, current.quarantine);
            await syncDirectory(current.container);
            await options.fault?.("after-rename", manifest.id);
            const quarantined = await capture(current.quarantine, signal);

            if (!sameAfterRename(observed.entries, quarantined.entries))
              throw new Held(
                "snapshot-changed",
                "The allocation changed during quarantine; its bytes remain held.",
              );
            manifest.phase = {
              kind: "quarantined",
              capture: toCompactCapture(quarantined),
              authority: granted,
              quarantinedAt: now(),
            };
            await assertIdle(current.quarantine, signal);
          } else {
            if (
              manifest.phase.kind !== "quarantined" &&
              !(isOverride && manifest.phase.kind === "purge-intent")
            )
              throw new Held(
                "phase",
                "Only a quarantined allocation can be permanently removed.",
              );

            if (!isOverride) {
              const floor =
                Math.max(
                  manifest.phase.quarantinedAt,
                  input.expiryEnabledAt ?? 0,
                ) + MANAGED_HOLDING_MS;

              if (now() < floor)
                throw new Held(
                  "holding-period",
                  "The fixed seven-day restore period has not elapsed.",
                );
            }

            await preserveOutputReceipt(manifest);
            manifest.phase = {
              kind: "purge-intent",
              capture: compactObserved,
              authority: {
                kind: "granted",
                grant: effectiveGrant,
                reviewedAt: effectiveReviewedAt,
              },
              quarantinedAt: manifest.phase.quarantinedAt,
              intentAt: now(),
            };
            manifest.revision++;
            manifest.hold = platformHold();
            await save(manifest);
            savedTransitionIntent = true;
            await options.fault?.("after-intent", manifest.id);
            signal?.throwIfAborted();

            await assertNoMounts(current.quarantine, signal);

            let firstEntry = true;
            const copies: CopyChecks = new Map();
            const unlinkedInodes = new Set<string>();

            const entriesByRelative = new Map(
              observed.entries.map((item) => [item.relative, item]),
            );

            for (const expected of [...observed.entries].sort(
              (left, right) =>
                right.relative.split(path.sep).length -
                  left.relative.split(path.sep).length ||
                right.relative.localeCompare(left.relative),
            )) {
              signal?.throwIfAborted();
              await options.fault?.("before-unlink", manifest.id);

              if (firstEntry) {
                await recheckBeforeMutation(copies);
                firstEntry = false;
              }

              await assertUnlinkParents(
                manifest,
                installation,
                current.quarantine,
                entriesByRelative,
                expected.relative,
              );

              const target = expected.relative
                ? path.join(current.quarantine, expected.relative)
                : current.quarantine;

              const actual = await entry(
                target,
                expected.relative,
                expected.dev,
              );

              if (
                !sameEntry(actual, expected, {
                  directoryPurge:
                    expected.kind === "directory" &&
                    actual.kind === "directory",
                  unlinkedAlias:
                    actual.kind !== "directory" &&
                    unlinkedInodes.has(`${expected.dev}:${expected.ino}`),
                })
              )
                throw new Held(
                  "snapshot-changed",
                  "A purge entry changed identity; remaining bytes are held.",
                );

              if (mounts.recheck === "per-unlink")
                await assertNoMounts(current.quarantine, signal);

              for (const copy of copies.get(expected.relative) ?? []) {
                if (
                  (copy.marker && !(await protectedMarker(copy.marker))) ||
                  (await fs.realpath(copy.target)) !== copy.target ||
                  !sameEntry(
                    await entry(
                      copy.target,
                      copy.expected.relative,
                      copy.expected.dev,
                    ),
                    copy.expected,
                  )
                )
                  throw new Held(
                    "keeper-changed",
                    "The verified output changed during purge. Remaining files are held.",
                  );
              }

              signal?.throwIfAborted();

              if (expected.kind === "directory") await fs.rmdir(target);
              else {
                await fs.unlink(target);
                unlinkedInodes.add(`${expected.dev}:${expected.ino}`);
              }

              await options.fault?.("after-unlink", manifest.id);
            }

            await syncDirectory(current.container);
            manifest.phase = {
              kind: "removed",
              removedLogicalBytes: observed.snapshot.logicalBytes,
              removedAt: now(),
            };
          }
        }

        manifest.revision++;
        manifest.hold = platformHold();
        await save(manifest);
      } catch (error) {
        if (!savedTransitionIntent)
          restoreKeeperMetadata(manifest, beforeKeepers);
        hold(manifest, error);
        await save(manifest);
      }

      return project(manifest, installation);
    });
  }

  async function reconcileOne(
    manifest: Manifest,
    installation: Installation,
    signal?: AbortSignal,
  ) {
    if (manifest.phase.kind === "removed") {
      await save(manifest);

      return manifest;
    }

    try {
      await validateParents(manifest, installation);
      const current = paths(manifest, installation);
      const phase = manifest.phase;

      if (phase.kind === "purge-intent") {
        const payload = await statOrNull(current.payload);
        const quarantined = await statOrNull(current.quarantine);

        if (!payload && !quarantined) {
          manifest.phase = {
            kind: "removed",
            removedLogicalBytes: phase.capture.snapshot.logicalBytes,
            removedAt: now(),
          };
          manifest.revision++;
          manifest.hold = null;
          manifest.reason =
            "Interrupted permanent removal had no remaining bytes; finalized.";
          await save(manifest);

          return manifest;
        }

        throw new Held(
          "partial-purge",
          "A permanent-removal intent was interrupted. Remaining bytes are held; deletion is never automatically replayed.",
        );
      }

      if (
        phase.kind === "quarantine-intent" ||
        phase.kind === "restore-intent"
      ) {
        const payload = await statOrNull(current.payload);
        const quarantined = await statOrNull(current.quarantine);

        if (Boolean(payload) === Boolean(quarantined))
          throw new Held(
            "ambiguous-transition",
            "The interrupted transition has ambiguous physical paths; no effect will be replayed.",
          );
        const target = payload ? current.payload : current.quarantine;
        const observed = await fresh(manifest, installation, signal, target);
        const compactObserved = toCompactCapture(observed);
        const renamed = target !== currentPath(manifest, installation);

        if (!matchesStoredCapture(manifest, observed, renamed))
          throw new Held(
            "snapshot-changed",
            "The interrupted transition no longer matches its recorded exact tree.",
          );

        if (phase.kind === "quarantine-intent") {
          if (payload) {
            manifest.phase =
              phase.authority.kind === "granted"
                ? {
                    kind: "approved",
                    capture: compactObserved,
                    authority: phase.authority,
                  }
                : { kind: "kept", capture: compactObserved };
          } else
            manifest.phase = {
              kind: "quarantined",
              capture: compactObserved,
              authority: phase.authority,
              quarantinedAt: Math.max(phase.intentAt, now()),
            };
        } else
          manifest.phase = payload
            ? { kind: "kept", capture: compactObserved }
            : {
                kind: "quarantined",
                capture: compactObserved,
                authority: { kind: "revoked" },
                quarantinedAt: phase.quarantinedAt,
              };
        manifest.revision++;
        manifest.hold = platformHold();
        await save(manifest);
      } else if (await canPruneMissingPayload(manifest, installation)) {
        manifest.phase = {
          kind: "removed",
          removedLogicalBytes: 0,
          removedAt: now(),
        };
        manifest.revision++;
        manifest.hold = null;
        manifest.reason = "Allocation payload no longer exists; pruned.";
        await save(manifest);
      }
    } catch (error) {
      if (
        hasCode(error, "ENOENT") &&
        (await canPruneMissingPayload(manifest, installation))
      ) {
        manifest.phase = {
          kind: "removed",
          removedLogicalBytes: 0,
          removedAt: now(),
        };
        manifest.revision++;
        manifest.hold = null;
        manifest.reason = "Allocation payload no longer exists; pruned.";
        await save(manifest);

        return manifest;
      }

      hold(manifest, error);
      await save(manifest);
    }

    return manifest;
  }

  async function reconcile(
    { id }: { id: string | null },
    signal?: AbortSignal,
  ) {
    const ids =
      id === null
        ? (await fs.readdir(manifestsRoot))
            .filter((name) => name.endsWith(".json"))
            .map((name) => name.slice(0, -5))
        : [managedIdSchema.parse(id)];

    const result = [];

    for (const value of ids) {
      try {
        const projected = await serialize(async () => {
          const installation = await initialize();

          return project(
            await reconcileOne(await load(value), installation, signal),
            installation,
          );
        });

        result.push(projected);
      } catch (error) {
        if (id !== null) throw error;
        signal?.throwIfAborted();
        lastListErrors = [
          ...lastListErrors.filter((entry) => entry.id !== value),
          {
            id: value,
            message: error instanceof Error ? error.message : String(error),
          },
        ];
      }
    }

    return result;
  }

  async function reanchor(
    { previewDigest }: { previewDigest: string | null },
    signal?: AbortSignal,
  ) {
    return serialize(async () => {
      const started = Date.now();
      const installation = await initialize();
      const root = rootFor(installation);

      const expected = [
        home,
        path.join(home, "scratch"),
        path.join(home, "scratch", "omnyo"),
        root,
      ];

      if (installation.anchors.length !== expected.length)
        throw new Error("The managed namespace anchors are incomplete.");
      const anchors = [];

      for (const [index, target] of expected.entries()) {
        const previous = installation.anchors[index];
        const current = await directoryIdentity(target);

        if (previous?.path !== target || previous.identity.ino !== current.ino)
          throw new Error(
            "The managed namespace path or inode changed; reanchoring is refused.",
          );
        anchors.push({ path: target, identity: current });
      }

      const markerPath = path.join(root, ".managed-cleanup.json");
      const markerStat = await fs.lstat(markerPath);

      if (!markerStat.isFile() || markerStat.isSymbolicLink())
        throw new Error(
          "The managed namespace marker is not an ordinary file.",
        );

      const marker = z
        .object({ version: z.literal(1), installationId: managedIdSchema })
        .strict()
        .parse(JSON.parse(await fs.readFile(markerPath, "utf8")));

      if (marker.installationId !== installation.id)
        throw new Error("The managed namespace marker changed.");
      await assertNoMounts(root, signal);
      await assertIdle(root, signal);

      const names = (await fs.readdir(manifestsRoot))
        .filter((name) => name.endsWith(".json"))
        .sort();

      if (names.length > 2000)
        throw new Error(
          "The complete allocation list exceeded its metadata bound.",
        );
      const selected = [];

      for (const name of names) {
        signal?.throwIfAborted();

        if (Date.now() - started > 10000)
          throw new Error("The namespace preview exceeded its time bound.");
        const manifest = await load(name.slice(0, -5));

        if (
          manifest.phase.kind !== "allocated" &&
          manifest.phase.kind !== "kept"
        )
          throw new Error(
            "Reanchoring requires every allocation to be kept or allocated; active cleanup states remain held.",
          );
        assertConsumers(manifest, []);
        const current = paths(manifest, installation);
        const ownerIdentity = await directoryIdentity(current.owner);
        const containerIdentity = await directoryIdentity(current.container);
        const payloadIdentity = await directoryIdentity(current.payload);

        if (
          ownerIdentity.ino !== manifest.ownerIdentity.ino ||
          containerIdentity.ino !== manifest.containerIdentity.ino ||
          payloadIdentity.ino !== manifest.payloadIdentity.ino
        )
          throw new Error(
            "An allocation inode changed; reanchoring is refused.",
          );
        const observed = await capture(current.payload, signal);
        selected.push({
          manifest,
          ownerIdentity,
          containerIdentity,
          payloadIdentity,
          observed,
        });
      }

      const selectedDigest = digest({
        installation,
        anchors,
        marker,
        allocations: selected.map(
          ({
            manifest,
            ownerIdentity,
            containerIdentity,
            payloadIdentity,
            observed,
          }) => ({
            manifest,
            ownerIdentity,
            containerIdentity,
            payloadIdentity,
            entries: observed.entries,
          }),
        ),
      });

      if (previewDigest === null)
        return {
          digest: selectedDigest,
          allocationCount: selected.length,
          applied: false,
        };

      if (previewDigest !== selectedDigest)
        throw new Error(
          "The managed namespace changed. Preview reanchoring again.",
        );
      await assertIdle(root, signal);

      for (const item of selected) {
        signal?.throwIfAborted();

        if (
          (await capture(paths(item.manifest, installation).payload, signal))
            .snapshot.digest !== item.observed.snapshot.digest
        )
          throw new Error(
            "An allocation changed before reanchoring; remaining identities are held.",
          );
        item.manifest.ownerIdentity = item.ownerIdentity;
        item.manifest.containerIdentity = item.containerIdentity;
        item.manifest.payloadIdentity = item.payloadIdentity;
        revoke(item.manifest, null, "namespace-reanchored");
        item.manifest.reason =
          "Namespace identity explicitly reanchored; previous cleanup permission is revoked.";
        item.manifest.hold = platformHold();
        item.manifest.revision++;
        await save(item.manifest);
      }

      const updated = { ...installation, anchors };
      await atomicWrite(path.join(stateRoot, "installation.json"), updated);
      initialization = Promise.resolve(updated);

      return {
        digest: selectedDigest,
        allocationCount: selected.length,
        applied: true,
      };
    });
  }

  return {
    managedReanchor: reanchor,
    managedKeeperPaths: () => serialize(keeperPaths),
    managedKeeperRevision: () => keeperRevision,
    managedAllocate: allocate,
    managedInspect: inspect,
    managedInvestigate: (input: Exact, signal?: AbortSignal) =>
      serialize(() => investigateUnlocked(input, signal)),
    managedReceiptPreview: (input: Exact, signal?: AbortSignal) =>
      serialize(async () => (await receiptEvidence(input, signal)).preview),
    managedReceiptRepair: repairReceipt,
    managedList: (
      input: { id: string } | "recovery-preview" | null = null,
      signal?: AbortSignal,
    ) => serialize(() => list(input, signal)),
    managedListErrors: () => [...lastListErrors],
    managedOwnerDecision: ownerDecision,
    managedReview: review,
    managedReinstate: reinstate,
    managedTransition: transition,
    managedReconcile: reconcile,
  };
}

export type ManagedHost = ReturnType<typeof createManagedHost>;
