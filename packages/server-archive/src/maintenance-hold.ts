import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  identityAdoptionBindingSchema,
  maintenanceHoldSchema,
  type IdentityAdoptionBinding,
  type MaintenanceHold,
} from "@omnyo/domain";
import { withFileLock } from "@omnyo/config/file-lock";
import { formatAppRuntimeFilePath } from "@omnyo/config/app-runtime-file";
import { z } from "zod";
import { writeJsonFileAtomically } from "./json-file.js";
import {
  readRuntimeIdentity,
  verifyRuntimeIdentity,
  verifyWorkerRuntimeIdentity,
} from "./runtime-identity.js";
import { readServerImportFile, readServerMovedFile } from "./markers.js";

export const SERVER_MAINTENANCE_HOLD_FILE_NAME = "server-maintenance-hold.json";

export function readMaintenanceHold(dataDir: string): MaintenanceHold | null {
  let bytes: string;

  try {
    bytes = readFileSync(
      join(dataDir, SERVER_MAINTENANCE_HOLD_FILE_NAME),
      "utf8",
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }

  return maintenanceHoldSchema.parse(JSON.parse(bytes));
}

export async function writeMaintenanceHold(
  dataDir: string,
  hold: MaintenanceHold,
): Promise<void> {
  await writeJsonFileAtomically(
    join(dataDir, SERVER_MAINTENANCE_HOLD_FILE_NAME),
    maintenanceHoldSchema.parse(hold),
  );
}

export interface PromoteIdentityHoldInput {
  id: string;
  ownerId: string;
  serverHostId: string;
  expectedHoldSha256: string;
  binding: IdentityAdoptionBinding;
}

const identityHoldReceiptSchema = z
  .object({
    version: z.literal(1),
    id: z.string(),
    ownerId: z.string(),
    serverHostId: z.string(),
    originalHoldText: z.string(),
    originalHoldMode: z.number().int().nonnegative(),
    originalHoldSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    binding: identityAdoptionBindingSchema,
  })
  .strict();

export async function assertStoppedIdentityRuntimeOwnersV1(
  dataDir: string,
): Promise<void> {
  const lock = await lstat(join(dataDir, "daemon.lock.lock")).catch(
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    },
  );

  if (lock !== null)
    throw new Error("Stop the existing daemon owner before identity adoption");

  for (const path of new Set([
    formatAppRuntimeFilePath(dataDir),
    join(dataDir, "bb-app-runtime.json"),
  ])) {
    const raw = await readFile(path, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });

    if (raw === null) continue;

    const { pid } = z
      .object({
        pid: z.number().int().positive(),
        entryPath: z.string().min(1),
        surface: z.string().min(1),
        serverUrl: z.string().min(1),
        startedAt: z.string().min(1),
        version: z.string().min(1),
      })
      .parse(JSON.parse(raw));

    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH")
        continue;
      throw error;
    }

    throw new Error("Stop the existing runtime owner before identity adoption");
  }
}

export async function promoteDesktopUpdateHoldForIdentityV1(
  input: PromoteIdentityHoldInput,
): Promise<MaintenanceHold> {
  const binding = identityAdoptionBindingSchema.parse(input.binding);
  z.string()
    .regex(/^[a-f0-9]{64}$/u)
    .parse(input.expectedHoldSha256);

  for (const path of [
    binding.sourceDataDir,
    binding.destinationDataDir,
    binding.jobDir,
    binding.runtimeRoot,
  ])
    if (!isAbsolute(path) || resolve(path) !== path)
      throw new Error("Identity adoption requires exact absolute paths");

  const contains = (left: string, right: string) => {
    const path = relative(left, right);

    return (
      path === "" ||
      (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
    );
  };

  for (const [left, right] of [
    [binding.sourceDataDir, binding.destinationDataDir],
    [binding.sourceDataDir, binding.jobDir],
    [binding.destinationDataDir, binding.jobDir],
  ])
    if (contains(left, right) || contains(right, left))
      throw new Error("Identity adoption roots and job must be separate");

  for (const path of [binding.sourceDataDir, binding.runtimeRoot]) {
    const info = await lstat(path);

    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      (await realpath(path)) !== path ||
      (process.getuid !== undefined && info.uid !== process.getuid())
    )
      throw new Error("Identity adoption requires exact owned directories");
  }

  await mkdir(binding.jobDir, { recursive: true, mode: 0o700 });
  const job = await lstat(binding.jobDir);

  if (
    !job.isDirectory() ||
    job.isSymbolicLink() ||
    (await realpath(binding.jobDir)) !== binding.jobDir ||
    (process.getuid !== undefined && job.uid !== process.getuid())
  )
    throw new Error("Identity adoption job ownership differs");

  return withFileLock({
    path: join(binding.jobDir, "identity-hold-v1.lock"),
    timeoutMs: 1000,
    work: async () => {
      await assertStoppedIdentityRuntimeOwnersV1(binding.sourceDataDir);

      if (
        (
          await readFile(join(binding.sourceDataDir, "host-id"), "utf8")
        ).trim() !== input.serverHostId ||
        (await readServerImportFile(binding.sourceDataDir)) !== null ||
        (await readServerMovedFile(binding.sourceDataDir)) !== null
      )
        throw new Error("Identity adoption source authority differs");

      const identity = await (
        binding.ownerKind === "worker"
          ? verifyWorkerRuntimeIdentity
          : verifyRuntimeIdentity
      )(binding.runtimeRoot, await readRuntimeIdentity(binding.runtimeRoot));

      if (identity.runtimeSha256 !== binding.runtimeSha256)
        throw new Error("Identity adoption runtime artifact differs");

      const holdPath = join(
        binding.sourceDataDir,
        SERVER_MAINTENANCE_HOLD_FILE_NAME,
      );

      const holdInfo = await lstat(holdPath);

      if (
        !holdInfo.isFile() ||
        holdInfo.isSymbolicLink() ||
        (await realpath(holdPath)) !== holdPath
      )
        throw new Error(
          "Identity adoption hold must be an exact ordinary file",
        );
      const text = await readFile(holdPath, "utf8");
      const hold = maintenanceHoldSchema.parse(JSON.parse(text));
      const path = join(binding.jobDir, "identity-hold-v1.json");

      const existing = await readFile(path, "utf8").then(
        (raw) => identityHoldReceiptSchema.parse(JSON.parse(raw)),
        (error: unknown) => {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
          )
            return null;
          throw error;
        },
      );

      const original = existing?.originalHoldText ?? text;
      const sha = createHash("sha256").update(original).digest("hex");

      const expected = {
        version: 1,
        id: input.id,
        ownerId: input.ownerId,
        serverHostId: input.serverHostId,
        originalHoldText: original,
        originalHoldMode: existing?.originalHoldMode ?? holdInfo.mode & 0o777,
        originalHoldSha256: input.expectedHoldSha256,
        binding,
      };

      if (
        sha !== input.expectedHoldSha256 ||
        hold.id !== input.id ||
        hold.ownerId !== input.ownerId ||
        hold.serverHostId !== input.serverHostId ||
        hold.phase !== "held" ||
        (existing !== null &&
          JSON.stringify(existing) !== JSON.stringify(expected))
      )
        throw new Error("Identity adoption hold binding differs");

      const promoted: MaintenanceHold = {
        ...hold,
        kind: "migration",
        artifact: {
          archiveSha256: binding.archiveSha256,
          runtimeSha256: binding.runtimeSha256,
        },
        identityAdoption: binding,
      };

      if (hold.identityAdoption !== undefined) {
        if (
          JSON.stringify(hold) !== JSON.stringify(promoted) ||
          existing === null
        )
          throw new Error("Identity adoption promotion is ambiguous");

        return hold;
      }

      if (
        hold.kind !== "desktop-update" ||
        (hold.artifact !== null &&
          (hold.artifact.archiveSha256 !== binding.archiveSha256 ||
            hold.artifact.runtimeSha256 !== binding.runtimeSha256)) ||
        text !== original
      )
        throw new Error(
          "Identity adoption requires the actual stopped desktop-update hold",
        );

      if (existing === null)
        await writeJsonFileAtomically(path, expected, true);
      await assertStoppedIdentityRuntimeOwnersV1(binding.sourceDataDir);

      if ((await readFile(holdPath, "utf8")) !== text)
        throw new Error("Identity adoption hold changed before promotion");
      await writeMaintenanceHold(binding.sourceDataDir, promoted);

      return promoted;
    },
  });
}
