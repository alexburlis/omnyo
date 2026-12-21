import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Logger } from "@omnyo/config/logger-runtime";
import { safePluginSegment } from "@omnyo/process-utils";
import { z } from "zod";

const STORAGE_RETENTION_PLUGIN_ID = "omnyo--storage-retention";

const MANAGED_CLEANUP_DIR = "managed-cleanup";

const MANAGED_INSTALLATION_FILE = "installation.json";

const MANAGED_MARKER_FILE = ".managed-cleanup.json";

const MANAGED_NAMESPACE_SUFFIX = "--managed-cleanup";

const identitySchema = z
  .object({
    dev: z.string(),
    ino: z.string(),
    volumeId: z.string().optional(),
  })
  .strict();

const installationSchema = z
  .object({
    version: z.literal(1),
    id: z.uuid(),
    anchors: z.array(
      z
        .object({
          path: z.string(),
          identity: identitySchema,
        })
        .strict(),
    ),
  })
  .strict();

const markerSchema = z
  .object({
    version: z.literal(1),
    installationId: z.uuid(),
  })
  .strict();

export interface ResolveManagedScratchRootPathArgs {
  dataDir: string;
  homeDirectory?: string;
  logger?: Pick<Logger, "debug" | "warn">;
}

function hasFsCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export async function resolveManagedScratchRootPath(
  args: ResolveManagedScratchRootPathArgs,
): Promise<string | null> {
  const installationFile = path.join(
    args.dataDir,
    "plugins",
    safePluginSegment(STORAGE_RETENTION_PLUGIN_ID),
    "host-data",
    MANAGED_CLEANUP_DIR,
    MANAGED_INSTALLATION_FILE,
  );

  let rawInstallation: string;

  try {
    rawInstallation = await fs.readFile(installationFile, "utf8");
  } catch (error) {
    if (hasFsCode(error, "ENOENT") || hasFsCode(error, "ENOTDIR")) {
      return null;
    }

    args.logger?.warn({ err: error }, "Ignoring invalid managed scratch root");

    return null;
  }

  try {
    const installation = installationSchema.parse(JSON.parse(rawInstallation));
    const home = path.resolve(args.homeDirectory ?? os.homedir());
    const scratchDir = path.join(home, "scratch");
    const omnyoDir = path.join(scratchDir, "omnyo");

    const rootPath = path.join(
      omnyoDir,
      `${installation.id}${MANAGED_NAMESPACE_SUFFIX}`,
    );

    const expectedPaths = [home, scratchDir, omnyoDir, rootPath];

    if (installation.anchors.length !== expectedPaths.length) {
      throw new Error("Managed scratch namespace anchors are incomplete.");
    }

    for (const [index, expectedPath] of expectedPaths.entries()) {
      const anchor = installation.anchors[index];

      if (!anchor || anchor.path !== expectedPath) {
        throw new Error("Managed scratch anchor path mismatch.");
      }

      const stats = await fs.lstat(expectedPath, { bigint: true });

      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new Error("Managed scratch anchor is not an ordinary directory.");
      }

      if (String(stats.ino) !== anchor.identity.ino) {
        throw new Error("Managed scratch anchor inode changed.");
      }

      if (
        anchor.identity.volumeId === undefined &&
        String(stats.dev) !== anchor.identity.dev
      ) {
        throw new Error("Managed scratch anchor device changed.");
      }
    }

    const markerPath = path.join(rootPath, MANAGED_MARKER_FILE);
    const markerStats = await fs.lstat(markerPath, { bigint: true });

    if (!markerStats.isFile() || markerStats.isSymbolicLink()) {
      throw new Error("Managed scratch marker is not an ordinary file.");
    }

    const marker = markerSchema.parse(
      JSON.parse(await fs.readFile(markerPath, "utf8")),
    );

    if (marker.installationId !== installation.id) {
      throw new Error("Managed scratch marker installation ID mismatch.");
    }

    return rootPath;
  } catch (error) {
    args.logger?.warn({ err: error }, "Ignoring invalid managed scratch root");

    return null;
  }
}
