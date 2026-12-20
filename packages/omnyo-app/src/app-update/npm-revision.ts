import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  lstat,
  readFile,
  readdir,
  realpath,
  readlink,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, sep } from "node:path";
import { promisify } from "node:util";
import {
  compareReleaseVersions,
  parseReleaseVersion,
  RELEASE_VERSION_PATTERN,
} from "@omnyo/config/release-version";
import { z } from "zod";
import {
  formatAppUpdateVersionsDir,
  readAppUpdateState,
  readPrivateServerUpdateManifest,
  type NpmAppRevision,
} from "@omnyo/config/app-update";
import {
  publicationReceiptPath,
  readPublicationReceipt,
  withPublicationLock,
  withPublicationReceiptLock,
} from "../../../process-utils/src/publication-retention.mjs";
import { isPathWithin, isSamePath } from "./shim-support.js";

const packageJsonSchema = z
  .object({ version: z.string().min(1) })
  .passthrough();

const webBuildCommitSchema = z.object({
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/u),
});

export const NPM_REVISION_REQUIRED_FILES = [
  join("dist", "omnyo-app.js"),
  join("server", "dist", "index.js"),
  join("host-daemon", "dist", "daemon-bundle.mjs"),
  join("app", "dist", "index.html"),
] as const;

export function readNpmRevisionSourceCommit(
  packageRoot: string,
): string | null {
  try {
    const parsed = webBuildCommitSchema.safeParse(
      JSON.parse(
        readFileSync(
          join(packageRoot, "app", "dist", "web-build.json"),
          "utf8",
        ),
      ),
    );

    return parsed.success ? parsed.data.sourceCommit : null;
  } catch {
    return null;
  }
}

export function readPackageVersion(packageRoot: string): string | null {
  try {
    const parsed = packageJsonSchema.safeParse(
      JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")),
    );

    return parsed.success ? parsed.data.version : null;
  } catch {
    return null;
  }
}

export function isUsableNpmRevision(revision: NpmAppRevision): boolean {
  return (
    readPackageVersion(revision.packageRoot) === revision.version &&
    NPM_REVISION_REQUIRED_FILES.every((file) =>
      existsSync(join(revision.packageRoot, file)),
    )
  );
}

export function formatNpmRevisionInstallDir(
  dataDir: string,
  version: string,
): string {
  return join(formatAppUpdateVersionsDir(dataDir), version);
}

export function formatNpmRevisionPackageRoot(
  dataDir: string,
  version: string,
): string {
  return join(
    formatNpmRevisionInstallDir(dataDir, version),
    "node_modules",
    "omnyo-app",
  );
}

const publicationSchema = z
  .object({
    schema: z.literal(1),
    owner: z.literal("omnyo-runtime-publication"),
    jobId: z.string().min(1),
    sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
    version: z.string().min(1),
    runtimeSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    receiptPath: z.string().refine(isAbsolute),
    treeSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    activated: z.boolean(),
  })
  .strict();

async function resolvePublisherReceipt(path: string): Promise<string> {
  const supportDirectory = join(homedir(), "Library", "Application Support");
  const legacyStore = join(supportDirectory, "bb-private-releases");
  const legacyPrefix = legacyStore + sep;
  const normalized = normalize(path);

  if (process.platform !== "darwin" || !normalized.startsWith(legacyPrefix))
    return path;

  try {
    await lstat(legacyStore);

    return path;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }

  return join(
    supportDirectory,
    "omnyo-private-releases",
    normalized.slice(legacyPrefix.length),
  );
}

const publisherReceiptSchema = z.object({
  id: z.string(),
  sourceCommit: z.string(),
  status: z.string(),
  owner: z.object({ pid: z.number().int().positive() }).passthrough().nullish(),
});

function missingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readRuntimePublisherReceipts(
  versionsDir: string,
  publication: z.infer<typeof publicationSchema>,
) {
  const receiptPath = await resolvePublisherReceipt(publication.receiptPath);
  const receiptsDirectory = join(versionsDir, ".publisher-receipts");
  const path = normalize(receiptPath);

  const durable =
    path === receiptsDirectory || path.startsWith(receiptsDirectory + sep);

  const durablePath = publicationReceiptPath(versionsDir, {
    id: publication.jobId,
    sourceCommit: publication.sourceCommit,
    version: publication.version,
  });

  if (durable && receiptPath !== durablePath)
    throw new Error("Runtime publisher receipt binding is invalid.");

  async function read(path: string, receiptKind?: "durable-v1") {
    try {
      const info = await lstat(path);

      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)
        throw new Error(
          "Runtime publication requires a physical receipt file.",
        );

      return await readPublicationReceipt(
        versionsDir,
        { ...publication, receiptPath: path, receiptKind },
        publication.sourceCommit,
      );
    } catch (error) {
      if (missingFile(error)) return null;
      throw error;
    }
  }

  if (durable) {
    const receipt = await read(durablePath, "durable-v1");

    return receipt === null ? null : [receipt];
  }

  const [legacy, mirror] = await Promise.all([
    read(receiptPath),
    read(durablePath, "durable-v1"),
  ]);

  if (legacy === null) return null;

  return mirror === null ? [legacy] : [legacy, mirror];
}

function activePublisherOwner(receipt: z.infer<typeof publisherReceiptSchema>) {
  if (receipt.owner == null) return false;

  try {
    process.kill(receipt.owner.pid, 0);

    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

export async function markNpmRevisionActivated(
  dataDir: string,
  revision: NpmAppRevision,
): Promise<void> {
  const installDir = formatNpmRevisionInstallDir(dataDir, revision.version);

  if (
    !isSamePath(
      revision.packageRoot,
      formatNpmRevisionPackageRoot(dataDir, revision.version),
    )
  )
    return;

  const path = join(installDir, ".publication.json");

  const raw = await readFile(path, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });

  if (raw === null) return;

  const marker = publicationSchema.parse(JSON.parse(raw));

  if (marker.version !== revision.version)
    throw new Error("Running runtime ownership changed.");

  if (marker.activated) return;
  const pending = join(installDir, ".publication-pending-" + randomUUID());

  try {
    await writeFile(pending, JSON.stringify({ ...marker, activated: true }), {
      flag: "wx",
    });

    if ((await readFile(path, "utf8")) !== raw)
      throw new Error("Running runtime ownership changed during activation.");
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}

function compareTreePaths(left: string, right: string): number {
  const leftSegments = left.split("/");
  const rightSegments = right.split("/");
  const count = Math.min(leftSegments.length, rightSegments.length);

  for (let index = 0; index < count; index += 1) {
    const a = leftSegments[index]!;
    const b = rightSegments[index]!;

    if (a !== b) return a < b ? -1 : 1;
  }

  return leftSegments.length - rightSegments.length;
}

async function runtimeTreeDigest(root: string): Promise<string> {
  type TreeRecord =
    | { path: string; link: string }
    | { path: string; directory: true }
    | { path: string; bytes: number; sha256: string };

  const entries: Array<{
    path: string;
    kind: "symlink" | "directory" | "file";
  }> = [];

  async function collect(relative: string): Promise<void> {
    const names = (
      await readdir(relative ? join(root, relative) : root)
    ).sort();

    await Promise.all(
      names.map(async (name) => {
        if (!relative && name === ".publication.json") return;
        const path = relative ? relative + "/" + name : name;
        const info = await lstat(join(root, path));

        if (info.isSymbolicLink()) {
          entries.push({ path, kind: "symlink" });
        } else if (info.isDirectory()) {
          entries.push({ path, kind: "directory" });
          await collect(path);
        } else if (info.isFile()) {
          entries.push({ path, kind: "file" });
        } else {
          throw new Error("Runtime publication contains an unsupported file.");
        }
      }),
    );
  }

  await collect("");
  entries.sort((left, right) => compareTreePaths(left.path, right.path));

  const records = new Array<TreeRecord>(entries.length);
  let nextIndex = 0;
  const workerCount = Math.min(32, Math.max(1, entries.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;

        if (index >= entries.length) return;
        const item = entries[index];

        if (item === undefined) continue;

        if (item.kind === "symlink") {
          records[index] = {
            path: item.path,
            link: await readlink(join(root, item.path)),
          };
        } else if (item.kind === "directory") {
          records[index] = { path: item.path, directory: true };
        } else {
          const bytes = await readFile(join(root, item.path));
          records[index] = {
            path: item.path,
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          };
        }
      }
    }),
  );

  return createHash("sha256").update(JSON.stringify(records)).digest("hex");
}

async function saveNpmRetentionJournal(
  dataDir: string,
  journal: object,
): Promise<void> {
  const pending = join(dataDir, ".app-version-retention-" + randomUUID());

  try {
    await writeFile(pending, JSON.stringify(journal), {
      flag: "wx",
      mode: 0o600,
    });
    await rename(pending, join(dataDir, "app-version-retention.json"));
  } finally {
    await rm(pending, { force: true });
  }
}

export const PUBLIC_RELEASE_MARKER_FILE_NAME = ".public-release.json";

export const publicReleaseMarkerSchema = z
  .object({
    schema: z.literal(1),
    channel: z.literal("public-beta"),
    version: z.string().regex(RELEASE_VERSION_PATTERN),
    sha512: z.string().min(1),
    stagedAt: z.string().min(1),
  })
  .strict();

const execFileAsync = promisify(execFile);

export function processArgsReferenceDir(
  argsLine: string,
  dir: string,
): boolean {
  const normalizedDir = normalize(dir).replace(
    new RegExp(`${sep.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}+$`, "u"),
    "",
  );

  if (normalizedDir.length === 0) return false;
  let fromIndex = 0;

  while (true) {
    const matchIndex = argsLine.indexOf(normalizedDir, fromIndex);

    if (matchIndex === -1) return false;
    const prevChar = matchIndex === 0 ? undefined : argsLine[matchIndex - 1];
    const nextChar = argsLine[matchIndex + normalizedDir.length];

    const startsAtBoundary =
      prevChar === undefined || /[\s"'=:]/u.test(prevChar);

    const endsAtBoundary =
      nextChar === undefined || nextChar === sep || /[\s"']/u.test(nextChar);

    if (startsAtBoundary && endsAtBoundary) return true;
    fromIndex = matchIndex + 1;
  }
}

function createActiveProcessChecker(): (
  installDir: string,
) => Promise<boolean | "unknown"> {
  let psLinesPromise: Promise<string[] | null> | null = null;

  const readPsLines = (): Promise<string[] | null> => {
    if (psLinesPromise !== null) return psLinesPromise;

    psLinesPromise = (async () => {
      if (process.platform === "win32") return null;

      try {
        const { stdout } = await execFileAsync(
          "/bin/ps",
          ["-axo", "pid=,args="],
          {
            env: { ...process.env, LC_ALL: "C" },
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
            timeout: 5_000,
          },
        );

        return stdout.split(/\r?\n/u).filter((line) => line.trim().length > 0);
      } catch {
        return null;
      }
    })();

    return psLinesPromise;
  };

  return async (installDir) => {
    const lines = await readPsLines();

    if (lines === null) return "unknown";

    const candidates = new Set<string>([normalize(installDir)]);

    try {
      candidates.add(normalize(await realpath(installDir)));
    } catch (error) {
      if (!missingFile(error)) return "unknown";
    }

    for (const line of lines) {
      for (const candidate of candidates) {
        if (processArgsReferenceDir(line, candidate)) return true;
      }
    }

    return false;
  };
}

type PruneNpmRevisionsArgs = {
  bootstrapEntryPath: string;
  dataDir: string;
  hasActiveProcessInDir?: (installDir: string) => Promise<boolean | "unknown">;
  keepPackageRoots: readonly string[];
};

export async function pruneNpmRevisions(args: PruneNpmRevisionsArgs): Promise<{
  removed: string[];
  held: Array<{ entry: string; reason: string }>;
}> {
  let versionsDir: string;

  try {
    versionsDir = formatAppUpdateVersionsDir(await realpath(args.dataDir));
    await lstat(versionsDir);
  } catch (error) {
    if (missingFile(error)) return { removed: [], held: [] };
    throw error;
  }

  return withPublicationLock(versionsDir, () =>
    pruneLockedRevisions(args, versionsDir),
  );
}

async function pruneLockedRevisions(
  args: PruneNpmRevisionsArgs,
  versionsDir: string,
) {
  const entries = (await readdir(versionsDir)).filter(
    (entry) => entry !== ".publication-lock",
  );

  const priorJournal = await readFile(
    join(args.dataDir, "app-version-retention.json"),
    "utf8",
  ).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });

  if (priorJournal !== null) {
    const prior = z
      .object({
        schema: z.literal(1),
        owner: z.literal("omnyo-runtime-retention"),
        status: z.string(),
      })
      .parse(JSON.parse(priorJournal));

    if (prior.status !== "complete")
      throw new Error(
        "Runtime retention has an unresolved app-version-retention.json journal; existing inputs were preserved.",
      );
  }

  const state = await readAppUpdateState(args.dataDir);
  const offer = await readPrivateServerUpdateManifest(args.dataDir);

  if (offer.kind === "invalid") throw new Error(offer.message);
  const bindings = JSON.stringify({ state, offer });
  const protectedRoots = [...args.keepPackageRoots];
  const protectedVersions: string[] = [];

  const checkActiveProcess =
    args.hasActiveProcessInDir ?? createActiveProcessChecker();

  const addProtectedVersion = (version: string | null | undefined) => {
    if (version && parseReleaseVersion(version) !== null) {
      protectedVersions.push(version);
    }
  };

  for (const revision of [
    state.current,
    state.pending?.from,
    state.pending?.to,
    state.lastResult?.from,
    state.lastResult?.to,
  ]) {
    if (revision?.kind === "npm") {
      protectedRoots.push(revision.packageRoot);
      addProtectedVersion(revision.version);
    }
  }

  for (const root of args.keepPackageRoots) {
    addProtectedVersion(readPackageVersion(root));
  }

  const highestProtectedVersion = protectedVersions.reduce<string | null>(
    (best, version) =>
      best === null || compareReleaseVersions(version, best) > 0
        ? version
        : best,
    null,
  );

  if (offer.kind === "available")
    protectedRoots.push(
      formatNpmRevisionPackageRoot(args.dataDir, offer.manifest.version),
    );
  const removed: string[] = [];
  const held: Array<{ entry: string; reason: string }> = [];

  for (const entry of entries.sort()) {
    const installDir = join(versionsDir, entry);
    const packageRoot = join(installDir, "node_modules", "omnyo-app");
    const hold = (reason: string) => held.push({ entry, reason });

    if (
      protectedRoots.some((root) => isSamePath(root, packageRoot)) ||
      isPathWithin(args.bootstrapEntryPath, installDir)
    ) {
      hold("current, rollback, bootstrap, approved offer or recovery binding");
      continue;
    }

    const info = await lstat(installDir);

    if (
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      parseReleaseVersion(entry) === null
    ) {
      hold("unknown entry or in-flight staging directory");
      continue;
    }

    const marker = await readFile(
      join(installDir, ".publication.json"),
      "utf8",
    ).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });

    if (marker === null) {
      const publicMarkerRaw = await readFile(
        join(installDir, PUBLIC_RELEASE_MARKER_FILE_NAME),
        "utf8",
      ).catch((error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return null;
        throw error;
      });

      if (publicMarkerRaw === null) {
        hold("legacy runtime has no producer ownership");
        continue;
      }

      let publicMarkerJson: unknown;

      try {
        publicMarkerJson = JSON.parse(publicMarkerRaw);
      } catch {
        hold("public runtime metadata is invalid or incomplete");
        continue;
      }

      const parsedPublic =
        publicReleaseMarkerSchema.safeParse(publicMarkerJson);

      if (
        !parsedPublic.success ||
        parsedPublic.data.version !== entry ||
        !isUsableNpmRevision({ kind: "npm", version: entry, packageRoot })
      ) {
        hold("public runtime metadata is invalid or incomplete");
        continue;
      }

      if (
        highestProtectedVersion === null ||
        compareReleaseVersions(entry, highestProtectedVersion) >= 0
      ) {
        hold("public runtime is not superseded by an active version");
        continue;
      }

      const active = await checkActiveProcess(installDir);

      if (active === true) {
        hold("superseded public runtime still has live processes");
        continue;
      }

      if (active === "unknown") {
        hold("active process check unavailable");
        continue;
      }

      const fresh = JSON.stringify({
        state: await readAppUpdateState(args.dataDir),
        offer: await readPrivateServerUpdateManifest(args.dataDir),
      });

      if (fresh !== bindings)
        throw new Error(
          "Runtime retention bindings changed; retry after the update settles.",
        );

      if (
        (await readFile(
          join(installDir, PUBLIC_RELEASE_MARKER_FILE_NAME),
          "utf8",
        )) !== publicMarkerRaw
      )
        throw new Error("Public runtime ownership changed before removal.");

      const journal = {
        schema: 1,
        owner: "omnyo-runtime-retention",
        kind: "public-release",
        status: "removing",
        entry,
        packageRoot,
        markerSha256: createHash("sha256")
          .update(publicMarkerRaw)
          .digest("hex"),
        bindingsSha256: createHash("sha256").update(bindings).digest("hex"),
      };

      await saveNpmRetentionJournal(args.dataDir, journal);

      try {
        await rm(installDir, { recursive: true });
        await saveNpmRetentionJournal(args.dataDir, {
          ...journal,
          status: "complete",
        });
      } catch (error) {
        await saveNpmRetentionJournal(args.dataDir, {
          ...journal,
          status: "ambiguous",
        });
        throw error;
      }

      removed.push(entry);
      continue;
    }

    const publication = publicationSchema.parse(JSON.parse(marker));

    if (
      publication.version !== entry ||
      !isUsableNpmRevision({ kind: "npm", version: entry, packageRoot })
    )
      throw new Error("Runtime publication ownership changed.");

    if (publication.activated) {
      hold("previously activated runtime has unknown packaged-web clients");
      continue;
    }

    const runtime = z
      .object({ runtimeSha256: z.string() })
      .parse(
        JSON.parse(
          await readFile(
            join(packageRoot, "dist", "runtime-identity.json"),
            "utf8",
          ),
        ),
      );

    if (runtime.runtimeSha256 !== publication.runtimeSha256)
      throw new Error("Runtime publication identity changed.");

    if (
      offer.kind !== "available" ||
      compareReleaseVersions(entry, offer.manifest.version) > 0
    ) {
      hold("runtime is not superseded by an approved offer");
      continue;
    }

    await withPublicationReceiptLock(versionsDir, async () => {
      const evidence = await readRuntimePublisherReceipts(
        versionsDir,
        publication,
      );

      if (evidence === null) {
        hold("publisher receipt is unavailable");

        return;
      }

      const receipts = evidence.map(({ value }) =>
        publisherReceiptSchema.parse(value),
      );

      if (
        receipts.some(
          (receipt) =>
            receipt.id !== publication.jobId ||
            receipt.sourceCommit !== publication.sourceCommit ||
            receipt.status !== "complete",
        )
      ) {
        hold("publisher job has active or unresolved recovery inputs");

        return;
      }

      if (receipts.some(activePublisherOwner)) {
        hold("publisher process still owns its recovery inputs");

        return;
      }

      const receiptDigests = evidence.map(({ sha256 }) => sha256);

      const fresh = JSON.stringify({
        state: await readAppUpdateState(args.dataDir),
        offer: await readPrivateServerUpdateManifest(args.dataDir),
      });

      if (fresh !== bindings)
        throw new Error(
          "Runtime retention bindings changed; retry after the update settles.",
        );

      if (
        (await readFile(join(installDir, ".publication.json"), "utf8")) !==
        marker
      )
        throw new Error(
          "Runtime publication ownership changed before removal.",
        );

      if ((await runtimeTreeDigest(installDir)) !== publication.treeSha256)
        throw new Error(
          "Runtime publication contents changed; unique or unknown data was preserved.",
        );

      const latestReceipts = await readRuntimePublisherReceipts(
        versionsDir,
        publication,
      );

      if (
        JSON.stringify({
          state: await readAppUpdateState(args.dataDir),
          offer: await readPrivateServerUpdateManifest(args.dataDir),
        }) !== bindings ||
        (await readFile(join(installDir, ".publication.json"), "utf8")) !==
          marker ||
        JSON.stringify(latestReceipts?.map(({ sha256 }) => sha256)) !==
          JSON.stringify(receiptDigests)
      )
        throw new Error(
          "Runtime retention ownership changed during inspection.",
        );

      const journal = {
        schema: 1,
        owner: "omnyo-runtime-retention",
        status: "removing",
        entry,
        packageRoot,
        treeSha256: publication.treeSha256,
        markerSha256: createHash("sha256").update(marker).digest("hex"),
        bindingsSha256: createHash("sha256").update(bindings).digest("hex"),
        receiptSha256: receiptDigests[0],
      };

      await saveNpmRetentionJournal(args.dataDir, journal);

      try {
        await rm(installDir, { recursive: true });
        await saveNpmRetentionJournal(args.dataDir, {
          ...journal,
          status: "complete",
        });
      } catch (error) {
        await saveNpmRetentionJournal(args.dataDir, {
          ...journal,
          status: "ambiguous",
        });
        throw error;
      }

      removed.push(entry);
    });
  }

  return { removed, held };
}
