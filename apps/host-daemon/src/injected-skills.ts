import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { resolveDataDirSkillsRootPath } from "@omnyo/config/skill-storage-paths";
import type { AgentRuntimeSkillRoot } from "@omnyo/agent-runtime";
import type { HostDaemonInjectedSkillSource } from "@omnyo/host-daemon-contract";
import type { HostDaemonSkillTree } from "@omnyo/host-daemon-contract";
import {
  generatedDirectoryName,
  isPathWithinDirectory,
} from "@omnyo/process-utils";
import { isBlockedHostSkill, SKILL_FILE_NAME } from "./command-discovery.js";
import { isFsErrorWithCode } from "./fs-errors.js";
import { runInSerialLane } from "./serial-lane.js";
import type { FetchSkillTree } from "./skill-trees.js";
import type { LocalSkillCollection } from "./workspace-read-protocol.js";

const STAGING_ROOT_SEGMENTS = ["runtime", "global-skills"] as const;

const STORE_ROOT_SEGMENTS = ["runtime", "skill-store"] as const;

const STORE_CONTENT_DIR = "content";

const STORE_COMPLETE_MARKER = ".complete";

const STORE_LAST_USED_MARKER = ".last-used";

export const MAX_SKILL_STORE_TREES = 64;

const STALE_TEMP_STAGING_DIR_AGE_MS = 60 * 60 * 1000;

const STAGE_CATALOG_FILE = "catalog.json";

const WINDOWS_RENAME_RETRY_BUDGET_MS = 5_000;

const WINDOWS_TRANSIENT_RENAME_CODES = ["EPERM", "EACCES", "EBUSY"] as const;

const SKILL_NAME_PATTERN = /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;

const MAX_STAGED_SKILL_FILES = 1_000;

const MAX_STAGED_SKILL_BYTES = 10 * 1024 * 1024;

const MAX_STAGED_SKILL_DEPTH = 24;

export const EMPTY_SKILL_CATALOG_HASH = createHash("sha256")
  .update("bb-global-skills-v1-empty")
  .digest("hex");

export interface InjectedSkillsLogger {
  debug(context: object, message: string): void;
  warn(context: object, message: string): void;
}

interface StageInjectedSkillSourcesArgs {
  dataDir: string;
  fetchSkillTree?: FetchSkillTree;
  injectedSkillSources: readonly HostDaemonInjectedSkillSource[];
  logger?: InjectedSkillsLogger;
  useLocalSkillTreeMemo?: boolean;
  collectLocalTree?: (
    source: LocalInjectedSkillSource,
  ) => Promise<LocalSkillCollection>;
}

export type LocalInjectedSkillSource = Exclude<
  HostDaemonInjectedSkillSource,
  { kind: "tree" }
>;

interface CleanupInjectedSkillStagingDirsArgs {
  dataDir: string;
  keepCatalogHashes: readonly string[];
  logger?: InjectedSkillsLogger;
}

interface StagedInjectedSkills {
  catalogHash: string;
  skillRoots: readonly AgentRuntimeSkillRoot[];
  stagedSkillsPath: string | null;
}

interface CopyInjectedSkillSourceArgs {
  destinationPath: string;
  name: string;
  sourceRootPath: string;
  skillFilePath: string;
}

interface CollectedSkillFile {
  bytes: Buffer;
  contentSha256: string;
  mode: number;
  relativePath: string;
}

interface CollectedSkillDirectory {
  relativePath: string;
}

interface CollectedSkillTree {
  directories: CollectedSkillDirectory[];
  files: CollectedSkillFile[];
  source: HostDaemonInjectedSkillSource;
  totalBytes: number;
}

interface CollectSkillTreeArgs {
  source: HostDaemonInjectedSkillSource;
  sourceRootPath: string;
  skillFilePath: string;
}

interface CollectSkillDirectoryArgs {
  portable?: boolean;
  name: string;
  sourceRootPath: string;
  skillFilePath: string;
}

interface WalkSkillTreeArgs {
  portable: boolean;
  currentPath: string;
  depth: number;
  rootPath: string;
  state: SkillTreeCollectionState;
}

interface SkillTreeCollectionState {
  directories: CollectedSkillDirectory[];
  files: CollectedSkillFile[];
  totalBytes: number;
}

interface StageTreeArgs {
  skillDirectoryPath: string;
  tree: SkillTreeCollectionState;
}

interface WriteStageRootArgs {
  catalogHash: string;
  dataDir: string;
  trees: readonly CollectedSkillTree[];
}

interface BuildSkillRootsArgs {
  catalogHash: string;
  stageRootPath: string;
  trees: readonly CollectedSkillTree[];
}

interface CatalogSkillEntry {
  description: string;
  name: string;
  sourceRootPath: string;
  sourceType: HostDaemonInjectedSkillSource["sourceType"];
  visibility?: "eager" | "deferred";
}

interface CatalogFile {
  catalogHash: string;
  generatedAt: string;
  skills: CatalogSkillEntry[];
}

interface CreateCatalogFileArgs {
  catalogHash: string;
  trees: readonly CollectedSkillTree[];
}

const MAX_COLLECTED_TREE_MEMOS = 256;

const collectedTreeMemos = new Map<string, SkillTreeCollectionState>();

const scheduledSkillStoreGcs = new Set<string>();

const pendingStageRootWrites = new Map<string, Promise<string>>();

const pendingSkillTreePulls = new Map<string, Promise<string>>();

const skillStoreQueues = new Map<string, Promise<void>>();

const activeSkillTreeStages = new Map<string, Map<string, number>>();

function markActiveSkillTreeStages(
  dataDir: string,
  treeHashes: readonly string[],
): void {
  const counts =
    activeSkillTreeStages.get(dataDir) ?? new Map<string, number>();

  for (const treeHash of treeHashes) {
    counts.set(treeHash, (counts.get(treeHash) ?? 0) + 1);
  }

  activeSkillTreeStages.set(dataDir, counts);
}

function unmarkActiveSkillTreeStages(
  dataDir: string,
  treeHashes: readonly string[],
): void {
  const counts = activeSkillTreeStages.get(dataDir);

  if (!counts) return;

  for (const treeHash of treeHashes) {
    const count = counts.get(treeHash) ?? 0;

    if (count <= 1) counts.delete(treeHash);
    else counts.set(treeHash, count - 1);
  }

  if (counts.size === 0) activeSkillTreeStages.delete(dataDir);
}

function createNoopLogger(): InjectedSkillsLogger {
  return {
    debug: () => undefined,
    warn: () => undefined,
  };
}

function resolveStagingRootPath(dataDir: string): string {
  return path.join(dataDir, ...STAGING_ROOT_SEGMENTS);
}

function resolveStageRootPath(dataDir: string, catalogHash: string): string {
  return path.join(resolveStagingRootPath(dataDir), catalogHash);
}

export async function ensureDataDirSkillsRootPath(
  dataDir: string,
): Promise<string> {
  const dataDirSkillsRootPath = resolveDataDirSkillsRootPath(dataDir);
  await fs.mkdir(dataDirSkillsRootPath, { recursive: true });

  return dataDirSkillsRootPath;
}

function normalizeRelativePath(relativePath: string): string {
  return relativePath.split(path.sep).join("/");
}

function sortDirentsByName(left: Dirent, right: Dirent): number {
  return compareStringsByCodePoint(left.name, right.name);
}

function sortTreesByName(
  left: CollectedSkillTree,
  right: CollectedSkillTree,
): number {
  return compareStringsByCodePoint(left.source.name, right.source.name);
}

function compareStringsByCodePoint(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertUsableSkillDirectory(args: CollectSkillDirectoryArgs): void {
  const { name, sourceRootPath, skillFilePath } = args;

  if (!SKILL_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid injected skill name: ${name}`);
  }

  if (!path.isAbsolute(sourceRootPath)) {
    throw new Error(
      `Injected skill source root must be absolute: ${sourceRootPath}`,
    );
  }

  if (!path.isAbsolute(skillFilePath)) {
    throw new Error(
      `Injected skill file path must be absolute: ${skillFilePath}`,
    );
  }

  if (!isPathWithinDirectory(sourceRootPath, skillFilePath)) {
    throw new Error(
      `Injected skill file path escapes source root: ${skillFilePath}`,
    );
  }

  if (path.basename(skillFilePath) !== SKILL_FILE_NAME) {
    throw new Error(
      `Injected skill file path must end with ${SKILL_FILE_NAME}: ${skillFilePath}`,
    );
  }
}

async function walkSkillTree(args: WalkSkillTreeArgs): Promise<void> {
  if (args.depth > MAX_STAGED_SKILL_DEPTH) {
    throw new Error(
      `Skill tree exceeds max depth ${MAX_STAGED_SKILL_DEPTH}: ${args.rootPath}`,
    );
  }

  const entries = (
    await fs.readdir(args.currentPath, {
      withFileTypes: true,
    })
  ).sort(sortDirentsByName);

  for (const entry of entries) {
    if (
      args.portable &&
      (entry.name.startsWith(".") ||
        ["node_modules", "__pycache__"].includes(entry.name))
    )
      continue;
    const sourcePath = path.join(args.currentPath, entry.name);

    if (!isPathWithinDirectory(args.rootPath, sourcePath)) {
      throw new Error(`Skill tree entry escapes source root: ${sourcePath}`);
    }

    const relativePath = normalizeRelativePath(
      path.relative(args.rootPath, sourcePath),
    );

    const entryStat = await fs.lstat(sourcePath);

    if (entryStat.isSymbolicLink()) {
      throw new Error(`Skill tree contains a symlink: ${sourcePath}`);
    }

    if (entryStat.isDirectory()) {
      args.state.directories.push({ relativePath });
      await walkSkillTree({
        portable: args.portable,
        currentPath: sourcePath,
        depth: args.depth + 1,
        rootPath: args.rootPath,
        state: args.state,
      });
      continue;
    }

    if (
      args.portable &&
      (entryStat.nlink !== 1 ||
        /^(?:credentials(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|p12|key))$/iu.test(
          entry.name,
        ))
    )
      throw new Error("Cannot export private or linked skill files");

    if (!entryStat.isFile()) {
      throw new Error(`Skill tree entry is not a regular file: ${sourcePath}`);
    }

    if (args.state.files.length + 1 > MAX_STAGED_SKILL_FILES) {
      throw new Error(
        `Skill tree exceeds max file count ${MAX_STAGED_SKILL_FILES}: ${args.rootPath}`,
      );
    }

    if (args.state.totalBytes + entryStat.size > MAX_STAGED_SKILL_BYTES) {
      throw new Error(
        `Skill tree exceeds max byte count ${MAX_STAGED_SKILL_BYTES}: ${args.rootPath}`,
      );
    }

    const bytes = await fs.readFile(sourcePath);

    if (
      args.portable &&
      (bytes.length !== entryStat.size ||
        (await fs.realpath(sourcePath)) !== sourcePath)
    )
      throw new Error("Skill changed while reading");
    args.state.files.push({
      bytes,
      contentSha256: sha256Hex(bytes),
      mode: entryStat.mode & 0o777,
      relativePath,
    });
    args.state.totalBytes += entryStat.size;
  }
}

async function collectSkillDirectory(
  args: CollectSkillDirectoryArgs,
): Promise<SkillTreeCollectionState> {
  assertUsableSkillDirectory(args);
  const rootStat = await fs.lstat(args.sourceRootPath);

  if (rootStat.isSymbolicLink()) {
    throw new Error(
      `Injected skill source root is a symlink: ${args.sourceRootPath}`,
    );
  }

  if (!rootStat.isDirectory()) {
    throw new Error(
      `Injected skill source root is not a directory: ${args.sourceRootPath}`,
    );
  }

  const skillFileStat = await fs.lstat(args.skillFilePath);

  if (skillFileStat.isSymbolicLink()) {
    throw new Error(`Injected skill file is a symlink: ${args.skillFilePath}`);
  }

  if (!skillFileStat.isFile()) {
    throw new Error(
      `Injected skill file is not a regular file: ${args.skillFilePath}`,
    );
  }

  if (await isBlockedHostSkill(args.skillFilePath))
    throw new Error("Injected skill source is blocked by the skill policy");

  const state: SkillTreeCollectionState = {
    directories: [],
    files: [],
    totalBytes: 0,
  };

  await walkSkillTree({
    portable: args.portable === true,
    currentPath: args.sourceRootPath,
    depth: 0,
    rootPath: args.sourceRootPath,
    state,
  });

  return state;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function rememberCollectedTree(
  key: string,
  tree: SkillTreeCollectionState,
): void {
  collectedTreeMemos.delete(key);
  collectedTreeMemos.set(key, tree);

  if (collectedTreeMemos.size > MAX_COLLECTED_TREE_MEMOS) {
    const oldestKey = collectedTreeMemos.keys().next().value;

    if (oldestKey !== undefined) {
      collectedTreeMemos.delete(oldestKey);
    }
  }
}

function recallCollectedTree(key: string): SkillTreeCollectionState | null {
  const tree = collectedTreeMemos.get(key);

  if (tree === undefined) {
    return null;
  }

  rememberCollectedTree(key, tree);

  return tree;
}

function toCollectedSkillTree(
  source: HostDaemonInjectedSkillSource,
  state: SkillTreeCollectionState,
): CollectedSkillTree {
  return {
    directories: state.directories,
    files: state.files,
    source,
    totalBytes: state.totalBytes,
  };
}

async function collectSkillTree(
  args: CollectSkillTreeArgs,
): Promise<CollectedSkillTree> {
  return toCollectedSkillTree(
    args.source,
    await collectSkillDirectory({
      name: args.source.name,
      sourceRootPath: args.sourceRootPath,
      skillFilePath: args.skillFilePath,
    }),
  );
}

export async function collectLocalSkillSource(
  source: LocalInjectedSkillSource,
): Promise<LocalSkillCollection> {
  const tree = await collectSkillTree({
    source,
    sourceRootPath: source.sourceRootPath,
    skillFilePath: source.skillFilePath,
  });

  return {
    directories: tree.directories,
    files: tree.files.map(({ bytes, ...file }) => ({
      ...file,
      contentBase64: bytes.toString("base64"),
    })),
    totalBytes: tree.totalBytes,
  };
}

function decodeLocalSkillCollection(
  collection: LocalSkillCollection,
): SkillTreeCollectionState {
  let totalBytes = 0;

  const files = collection.files.map(({ contentBase64, ...file }) => {
    const bytes = decodeTreeEntryContent(contentBase64, file.relativePath);
    totalBytes += bytes.length;

    if (sha256Hex(bytes) !== file.contentSha256)
      throw new Error(
        `Injected skill content hash mismatch: ${file.relativePath}`,
      );

    return { ...file, bytes };
  });

  if (
    totalBytes !== collection.totalBytes ||
    totalBytes > MAX_STAGED_SKILL_BYTES ||
    files.length > MAX_STAGED_SKILL_FILES
  )
    throw new Error(
      "Injected skill collection exceeds its byte or file contract",
    );

  return { directories: collection.directories, files, totalBytes };
}

function storedTreeMemoKey(
  dataDir: string,
  source: Extract<HostDaemonInjectedSkillSource, { kind: "tree" }>,
): string {
  return `tree\0${source.name}\0${dataDir}\0${source.treeHash}\0${source.entryPath}`;
}

export function scheduleSkillStoreGc(
  dataDir: string,
  logger: InjectedSkillsLogger,
): void {
  if (scheduledSkillStoreGcs.has(dataDir)) {
    return;
  }

  scheduledSkillStoreGcs.add(dataDir);
  void runInSerialLane(skillStoreQueues, dataDir, () => {
    scheduledSkillStoreGcs.delete(dataDir);

    return gcSkillStore(dataDir);
  }).catch((error: unknown) => {
    logger.warn(
      {
        reason:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "Unable to garbage-collect the skill store",
      },
      "Failed to garbage-collect the skill store",
    );
  });
}

function hashCollectedTrees(trees: readonly CollectedSkillTree[]): string {
  const hash = createHash("sha256");
  hash.update("bb-global-skills-v1");

  for (const tree of trees) {
    hash.update("\0skill\0");
    hash.update(tree.source.name);
    hash.update("\0");
    hash.update(tree.source.description);
    hash.update("\0");
    hash.update(tree.source.sourceType);
    hash.update("\0");
    hash.update(
      tree.source.kind === "tree"
        ? tree.source.treeHash
        : tree.source.sourceRootPath,
    );

    if (tree.source.visibility === "deferred") {
      hash.update("\0visibility\0deferred");
    }

    for (const file of tree.files) {
      hash.update("\0file\0");
      hash.update(file.relativePath);
      hash.update("\0");
      hash.update(file.contentSha256);
      hash.update("\0");
      hash.update(file.mode.toString(8));
    }
  }

  return hash.digest("hex");
}

async function copyCollectedTree(args: StageTreeArgs): Promise<void> {
  await fs.mkdir(args.skillDirectoryPath, { recursive: true });

  for (const directory of args.tree.directories) {
    await fs.mkdir(path.join(args.skillDirectoryPath, directory.relativePath), {
      recursive: true,
    });
  }

  for (const file of args.tree.files) {
    const destinationPath = path.join(
      args.skillDirectoryPath,
      file.relativePath,
    );

    await fs.mkdir(path.dirname(destinationPath), { recursive: true });
    await fs.writeFile(destinationPath, file.bytes, { mode: file.mode });
    await fs.chmod(destinationPath, file.mode);
  }
}

export async function copyInjectedSkillSource(
  args: CopyInjectedSkillSourceArgs,
): Promise<void> {
  const tree = await collectSkillDirectory({
    name: args.name,
    sourceRootPath: args.sourceRootPath,
    skillFilePath: args.skillFilePath,
  });

  await copyCollectedTree({
    skillDirectoryPath: args.destinationPath,
    tree,
  });
}

function createCatalogFile(args: CreateCatalogFileArgs): CatalogFile {
  return {
    catalogHash: args.catalogHash,
    generatedAt: new Date().toISOString(),
    skills: args.trees.map((tree) => ({
      description: tree.source.description,
      name: tree.source.name,
      sourceRootPath:
        tree.source.kind === "tree"
          ? `skill-tree:${tree.source.treeHash}`
          : tree.source.sourceRootPath,
      sourceType: tree.source.sourceType,
      ...(tree.source.visibility !== undefined
        ? { visibility: tree.source.visibility }
        : {}),
    })),
  };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath);

    return true;
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) return false;
    throw error;
  }
}

function isWindowsTransientRenameError(error: unknown): boolean {
  return (
    process.platform === "win32" &&
    WINDOWS_TRANSIENT_RENAME_CODES.some((code) =>
      isFsErrorWithCode(error, code),
    )
  );
}

async function renameDirectoryIntoPlace(
  sourcePath: string,
  destinationPath: string,
): Promise<"renamed" | "destination-exists"> {
  const deadline = Date.now() + WINDOWS_RENAME_RETRY_BUDGET_MS;

  for (let delayMs = 20; ; delayMs = Math.min(delayMs * 2, 500)) {
    try {
      await fs.rename(sourcePath, destinationPath);

      return "renamed";
    } catch (error) {
      if (
        isFsErrorWithCode(error, "EEXIST") ||
        isFsErrorWithCode(error, "ENOTEMPTY")
      ) {
        return "destination-exists";
      }

      if (!isWindowsTransientRenameError(error)) throw error;

      if (await pathExists(destinationPath)) return "destination-exists";

      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function publishDirectory(args: {
  destinationPath: string;
  isComplete: (directoryPath: string) => Promise<boolean>;
  tempRootPath: string;
}): Promise<void> {
  if (
    (await renameDirectoryIntoPlace(
      args.tempRootPath,
      args.destinationPath,
    )) === "renamed" ||
    (await args.isComplete(args.destinationPath))
  ) {
    return;
  }

  await fs.rm(args.destinationPath, {
    recursive: true,
    force: true,
    maxRetries: 5,
  });

  if (
    (await renameDirectoryIntoPlace(
      args.tempRootPath,
      args.destinationPath,
    )) === "renamed" ||
    (await args.isComplete(args.destinationPath))
  ) {
    return;
  }

  throw new Error(
    `Unable to replace incomplete directory ${args.destinationPath}`,
  );
}

async function isStageRootComplete(stageRootPath: string): Promise<boolean> {
  return pathExists(path.join(stageRootPath, STAGE_CATALOG_FILE));
}

async function writeStageRoot(args: WriteStageRootArgs): Promise<string> {
  const stagingRootPath = resolveStagingRootPath(args.dataDir);
  const stageRootPath = resolveStageRootPath(args.dataDir, args.catalogHash);

  if (await isStageRootComplete(stageRootPath)) {
    return stageRootPath;
  }

  await fs.mkdir(stagingRootPath, { recursive: true });

  const tempRootPath = path.join(
    stagingRootPath,
    generatedDirectoryName(
      `.tmp-${args.catalogHash}-${process.pid}-${Date.now()}-${randomUUID()}`,
    ),
  );

  try {
    await fs.mkdir(path.join(tempRootPath, "skills"), { recursive: true });

    const hasDeferred = args.trees.some(
      (tree) => tree.source.visibility === "deferred",
    );

    if (hasDeferred) {
      await fs.mkdir(path.join(tempRootPath, "eager-skills"), {
        recursive: true,
      });
    }

    for (const tree of args.trees) {
      await copyCollectedTree({
        skillDirectoryPath: path.join(tempRootPath, "skills", tree.source.name),
        tree,
      });

      if (hasDeferred && tree.source.visibility !== "deferred") {
        await copyCollectedTree({
          skillDirectoryPath: path.join(
            tempRootPath,
            "eager-skills",
            tree.source.name,
          ),
          tree,
        });
      }
    }

    await fs.writeFile(
      path.join(tempRootPath, STAGE_CATALOG_FILE),
      `${JSON.stringify(
        createCatalogFile({
          catalogHash: args.catalogHash,
          trees: args.trees,
        }),
        null,
        2,
      )}\n`,
      "utf8",
    );
    await publishDirectory({
      destinationPath: stageRootPath,
      isComplete: isStageRootComplete,
      tempRootPath,
    });
  } finally {
    await fs.rm(tempRootPath, { recursive: true, force: true });
  }

  return stageRootPath;
}

function stageRootWriteKey(args: WriteStageRootArgs): string {
  return `${args.dataDir}\0${args.catalogHash}`;
}

async function writeStageRootOnce(args: WriteStageRootArgs): Promise<string> {
  const key = stageRootWriteKey(args);
  const pending = pendingStageRootWrites.get(key);

  if (pending) {
    return pending;
  }

  const write = writeStageRoot(args).finally(() => {
    pendingStageRootWrites.delete(key);
  });

  pendingStageRootWrites.set(key, write);

  return write;
}

function buildSkillRoots(args: BuildSkillRootsArgs): AgentRuntimeSkillRoot[] {
  const hasDeferred = args.trees.some(
    (tree) => tree.source.visibility === "deferred",
  );

  if (!hasDeferred) {
    return [
      {
        id: `global-skills:${args.catalogHash}`,
        path: path.join(args.stageRootPath, "skills"),
        skills: args.trees.map((tree) => ({
          name: tree.source.name,
          description: tree.source.description,
        })),
      },
    ];
  }

  const eagerTrees = args.trees.filter(
    (tree) => tree.source.visibility !== "deferred",
  );

  if (eagerTrees.length === 0) {
    return [];
  }

  return [
    {
      id: `global-skills:${args.catalogHash}:eager`,
      path: path.join(args.stageRootPath, "eager-skills"),
      skills: eagerTrees.map((tree) => ({
        name: tree.source.name,
        description: tree.source.description,
      })),
    },
  ];
}

function resolveSkillStoreRootPath(dataDir: string): string {
  return path.join(dataDir, ...STORE_ROOT_SEGMENTS);
}

function resolveStoredTreeRootPath(dataDir: string, treeHash: string): string {
  return path.join(resolveSkillStoreRootPath(dataDir), treeHash);
}

function decodeTreeEntryContent(
  contentBase64: string,
  entryPath: string,
): Buffer {
  const bytes = Buffer.from(contentBase64, "base64");
  const normalizedInput = contentBase64.replace(/=+$/u, "");
  const normalizedDecoded = bytes.toString("base64").replace(/=+$/u, "");

  if (normalizedInput !== normalizedDecoded) {
    throw new Error(
      `Skill tree entry has invalid base64 content: ${entryPath}`,
    );
  }

  return bytes;
}

function validatedTreeEntries(tree: HostDaemonSkillTree): CollectedSkillFile[] {
  const files: CollectedSkillFile[] = [];
  const paths = new Set<string>();
  let totalBytes = 0;

  for (const entry of tree.entries) {
    if (
      entry.path.includes("\\") ||
      path.posix.isAbsolute(entry.path) ||
      entry.path
        .split("/")
        .some((segment) => segment === "" || segment === "..")
    ) {
      throw new Error(`Skill tree entry has unsafe path: ${entry.path}`);
    }

    if (paths.has(entry.path)) {
      throw new Error(`Skill tree contains duplicate path: ${entry.path}`);
    }

    paths.add(entry.path);
    const bytes = decodeTreeEntryContent(entry.contentBase64, entry.path);
    totalBytes += bytes.length;

    if (files.length + 1 > MAX_STAGED_SKILL_FILES) {
      throw new Error(
        `Skill tree exceeds max file count ${MAX_STAGED_SKILL_FILES}`,
      );
    }

    if (totalBytes > MAX_STAGED_SKILL_BYTES) {
      throw new Error(
        `Skill tree exceeds max byte count ${MAX_STAGED_SKILL_BYTES}`,
      );
    }

    files.push({
      bytes,
      contentSha256: sha256Hex(bytes),
      mode: entry.mode,
      relativePath: entry.path,
    });
  }

  return files.sort((left, right) =>
    compareStringsByCodePoint(left.relativePath, right.relativePath),
  );
}

function hashStoredTreeFiles(files: readonly CollectedSkillFile[]): string {
  const hash = createHash("sha256");
  hash.update("bb-skill-tree-v1");

  for (const file of files) {
    hash.update("\0file\0");
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(file.mode.toString(8));
    hash.update("\0");
    hash.update(String(file.bytes.length));
    hash.update("\0");
    hash.update(file.bytes);
  }

  return hash.digest("hex");
}

export async function collectDeviceSkillTree(
  name: string,
  sourceRootPath: string,
): Promise<HostDaemonSkillTree> {
  const { files } = await collectSkillDirectory({
    name,
    sourceRootPath,
    skillFilePath: path.join(sourceRootPath, SKILL_FILE_NAME),
    portable: true,
  });

  files.sort((a, b) =>
    compareStringsByCodePoint(a.relativePath, b.relativePath),
  );

  return {
    treeHash: hashStoredTreeFiles(files),
    entries: files.map((file) => ({
      path: file.relativePath,
      mode: file.mode,
      contentBase64: file.bytes.toString("base64"),
    })),
  };
}

export async function hashInstalledSkillDirectory(args: {
  name: string;
  skillDirectoryPath: string;
}): Promise<string | null> {
  try {
    const sourceRootPath = await fs.realpath(args.skillDirectoryPath);

    const tree = await collectSkillDirectory({
      name: args.name,
      sourceRootPath,
      skillFilePath: path.join(sourceRootPath, SKILL_FILE_NAME),
    });

    return hashStoredTreeFiles(
      [...tree.files].sort((left, right) =>
        compareStringsByCodePoint(left.relativePath, right.relativePath),
      ),
    );
  } catch {
    return null;
  }
}

async function isStoredTreeComplete(treeRootPath: string): Promise<boolean> {
  try {
    await fs.access(path.join(treeRootPath, STORE_COMPLETE_MARKER));

    return (
      await fs.stat(path.join(treeRootPath, STORE_CONTENT_DIR))
    ).isDirectory();
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function touchStoredTree(treeRootPath: string): Promise<void> {
  await fs.writeFile(path.join(treeRootPath, STORE_LAST_USED_MARKER), "");
}

async function gcSkillStore(dataDir: string): Promise<void> {
  const exemptTreeHashes = new Set(
    activeSkillTreeStages.get(dataDir)?.keys() ?? [],
  );

  const storeRootPath = resolveSkillStoreRootPath(dataDir);
  let entries: Dirent[];

  try {
    entries = await fs.readdir(storeRootPath, { withFileTypes: true });
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) return;
    throw error;
  }

  const completeTrees: { name: string; usedAt: number }[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    if (entry.name.startsWith(".tmp-")) {
      const tempPath = path.join(storeRootPath, entry.name);

      if (
        /^\.tmp-[a-f0-9]{64}-/u.test(entry.name) &&
        Date.now() - (await fs.stat(tempPath)).mtimeMs >
          STALE_TEMP_STAGING_DIR_AGE_MS
      )
        await fs.rm(tempPath, { recursive: true, force: true });
      continue;
    }

    const treeRootPath = path.join(storeRootPath, entry.name);

    try {
      await fs.access(path.join(treeRootPath, STORE_COMPLETE_MARKER));

      const stat = await fs.stat(
        path.join(treeRootPath, STORE_LAST_USED_MARKER),
      );

      completeTrees.push({ name: entry.name, usedAt: stat.mtimeMs });
    } catch (error) {
      if (!isFsErrorWithCode(error, "ENOENT")) {
        throw error;
      }
    }
  }

  completeTrees.sort(
    (left, right) =>
      right.usedAt - left.usedAt ||
      compareStringsByCodePoint(left.name, right.name),
  );

  const removalCount = Math.max(
    0,
    completeTrees.length - MAX_SKILL_STORE_TREES,
  );

  const evictionCandidates = completeTrees.filter(
    (entry) => !exemptTreeHashes.has(entry.name),
  );

  await Promise.all(
    evictionCandidates
      .slice(Math.max(0, evictionCandidates.length - removalCount))
      .map((entry) =>
        fs.rm(path.join(storeRootPath, entry.name), {
          recursive: true,
          force: true,
        }),
      ),
  );
}

async function writeFetchedTreeToStore(args: {
  dataDir: string;
  tree: HostDaemonSkillTree;
  treeHash: string;
}): Promise<string> {
  if (args.tree.treeHash !== args.treeHash) {
    throw new Error(
      `Fetched skill tree hash mismatch: expected ${args.treeHash}, received ${args.tree.treeHash}`,
    );
  }

  const files = validatedTreeEntries(args.tree);
  const actualHash = hashStoredTreeFiles(files);

  if (actualHash !== args.treeHash) {
    throw new Error(
      `Fetched skill tree content hash mismatch: expected ${args.treeHash}, computed ${actualHash}`,
    );
  }

  const storeRootPath = resolveSkillStoreRootPath(args.dataDir);
  const treeRootPath = resolveStoredTreeRootPath(args.dataDir, args.treeHash);
  await fs.mkdir(storeRootPath, { recursive: true });

  const tempRootPath = path.join(
    storeRootPath,
    generatedDirectoryName(
      `.tmp-${args.treeHash}-${process.pid}-${Date.now()}-${randomUUID()}`,
    ),
  );

  const contentRootPath = path.join(tempRootPath, STORE_CONTENT_DIR);

  try {
    await fs.mkdir(contentRootPath, { recursive: true });

    for (const file of files) {
      const destinationPath = path.join(contentRootPath, file.relativePath);
      await fs.mkdir(path.dirname(destinationPath), { recursive: true });
      await fs.writeFile(destinationPath, file.bytes, { mode: file.mode });
      await fs.chmod(destinationPath, file.mode);
    }

    await fs.writeFile(path.join(tempRootPath, STORE_LAST_USED_MARKER), "");
    await fs.writeFile(
      path.join(tempRootPath, STORE_COMPLETE_MARKER),
      "complete\n",
    );
    await publishDirectory({
      destinationPath: treeRootPath,
      isComplete: isStoredTreeComplete,
      tempRootPath,
    });
  } finally {
    await fs.rm(tempRootPath, { recursive: true, force: true });
  }

  await touchStoredTree(treeRootPath);

  return path.join(treeRootPath, STORE_CONTENT_DIR);
}

const attachmentPins = new Map<string, Map<string, Map<string, number>>>();

export async function storeAttachedTree(
  dataDir: string,
  threadId: string,
  tree: HostDaemonSkillTree,
  logger: InjectedSkillsLogger,
) {
  const files = validatedTreeEntries(tree);

  if (
    !files.some((f) => f.relativePath === SKILL_FILE_NAME) ||
    files.some((f) =>
      f.relativePath
        .split("/")
        .some(
          (part) =>
            part.startsWith(".") || part.includes(":") || part.includes("\0"),
        ),
    ) ||
    hashStoredTreeFiles(files) !== tree.treeHash
  )
    throw new Error("Invalid device skill tree");

  const { treeHash } = tree;
  markActiveSkillTreeStages(dataDir, [treeHash]);

  try {
    const basePath = await ensureStoredSkillTree({
      dataDir,
      treeHash,
      fetchSkillTree: async () => tree,
    });

    const stored = await collectSkillDirectory({
      name: "attachment",
      sourceRootPath: basePath,
      skillFilePath: path.join(basePath, SKILL_FILE_NAME),
    });

    const byPath = new Map(files.map((file) => [file.relativePath, file]));

    if (
      stored.files.length !== files.length ||
      stored.files.some((file) => {
        const expected = byPath.get(file.relativePath);

        return (
          !expected ||
          expected.contentSha256 !== file.contentSha256 ||
          (process.platform !== "win32" && expected.mode !== file.mode)
        );
      })
    )
      throw new Error("Cached device skill has changed");

    const trees =
      attachmentPins.get(dataDir) ?? new Map<string, Map<string, number>>();

    attachmentPins.set(dataDir, trees);
    const pins = trees.get(threadId) ?? new Map<string, number>();
    trees.set(threadId, pins);

    if (!pins.has(treeHash)) markActiveSkillTreeStages(dataDir, [treeHash]);
    pins.set(treeHash, Date.now());

    return { basePath };
  } finally {
    unmarkActiveSkillTreeStages(dataDir, [treeHash]);
    scheduleSkillStoreGc(dataDir, logger);
  }
}

export function releaseThreadSkillAttachments(
  dataDir: string,
  threadId: string,
  logger: InjectedSkillsLogger = createNoopLogger(),
) {
  const trees = attachmentPins.get(dataDir);
  const pins = trees?.get(threadId);

  if (!trees || !pins) return;
  unmarkActiveSkillTreeStages(dataDir, [...pins.keys()]);
  trees.delete(threadId);

  if (!trees.size) attachmentPins.delete(dataDir);
  scheduleSkillStoreGc(dataDir, logger);
}

export function releaseIdleSkillAttachments(
  dataDir: string,
  live: ReadonlySet<string>,
  logger: InjectedSkillsLogger = createNoopLogger(),
) {
  const trees = attachmentPins.get(dataDir);

  if (!trees) return;

  for (const [threadId, pins] of trees) {
    if (live.has(threadId)) continue;

    for (const [hash, at] of pins) {
      if (Date.now() - at < 60000) continue;
      unmarkActiveSkillTreeStages(dataDir, [hash]);
      pins.delete(hash);
    }

    if (!pins.size) trees.delete(threadId);
  }

  if (!trees.size) attachmentPins.delete(dataDir);
  scheduleSkillStoreGc(dataDir, logger);
}

export async function ensureStoredSkillTree(args: {
  dataDir: string;
  fetchSkillTree: FetchSkillTree;
  treeHash: string;
}): Promise<string> {
  const key = `${args.dataDir}\0${args.treeHash}`;
  const pending = pendingSkillTreePulls.get(key);

  if (pending) {
    return pending;
  }

  const pull = runInSerialLane(skillStoreQueues, args.dataDir, async () => {
    const treeRootPath = resolveStoredTreeRootPath(args.dataDir, args.treeHash);

    if (await isStoredTreeComplete(treeRootPath)) {
      await touchStoredTree(treeRootPath);

      return path.join(treeRootPath, STORE_CONTENT_DIR);
    }

    return writeFetchedTreeToStore({
      dataDir: args.dataDir,
      tree: await args.fetchSkillTree(args.treeHash),
      treeHash: args.treeHash,
    });
  }).finally(() => pendingSkillTreePulls.delete(key));

  pendingSkillTreePulls.set(key, pull);

  return pull;
}

const LOCAL_SKILL_COLLECTION_CONCURRENCY = 4;

const MAX_LOCAL_SKILL_MEMO_ENTRIES = 500;

interface MemoizedLocalSkillTree {
  signature: string;
  tree: SkillTreeCollectionState;
}

const localSkillTreeMemo = new Map<string, MemoizedLocalSkillTree>();

async function localSkillSourceSignature(
  source: Exclude<HostDaemonInjectedSkillSource, { kind: "tree" }>,
): Promise<string | null> {
  try {
    const dirStat = await fs.lstat(source.sourceRootPath);
    const fileStat = await fs.lstat(source.skillFilePath);

    if (dirStat.isSymbolicLink() || fileStat.isSymbolicLink()) {
      return null;
    }

    return `${dirStat.ino}:${dirStat.mtimeMs}:${dirStat.ctimeMs}:${dirStat.size}|${fileStat.ino}:${fileStat.mtimeMs}:${fileStat.ctimeMs}:${fileStat.size}`;
  } catch {
    return null;
  }
}

export async function stageInjectedSkillSources(
  args: StageInjectedSkillSourcesArgs,
): Promise<StagedInjectedSkills> {
  if (args.injectedSkillSources.length === 0) {
    return {
      catalogHash: EMPTY_SKILL_CATALOG_HASH,
      skillRoots: [],
      stagedSkillsPath: null,
    };
  }

  const logger = args.logger ?? createNoopLogger();
  const trees: CollectedSkillTree[] = [];

  const sortedSources = [...args.injectedSkillSources].sort((left, right) =>
    compareStringsByCodePoint(left.name, right.name),
  );

  const stagedTreeHashes = sortedSources.flatMap((source) =>
    source.kind === "tree" ? [source.treeHash] : [],
  );

  let pulledStoredTree = false;
  markActiveSkillTreeStages(args.dataDir, stagedTreeHashes);

  try {
    const localSources: Exclude<
      HostDaemonInjectedSkillSource,
      { kind: "tree" }
    >[] = [];

    for (const source of sortedSources) {
      if (source.kind === "tree") {
        const memoKey = storedTreeMemoKey(args.dataDir, source);
        const remembered = recallCollectedTree(memoKey);

        if (remembered !== null) {
          trees.push(toCollectedSkillTree(source, remembered));
          continue;
        }

        try {
          if (args.fetchSkillTree === undefined) {
            throw new Error("Skill tree fetch transport is unavailable");
          }

          pulledStoredTree = true;

          const sourceRootPath = await ensureStoredSkillTree({
            dataDir: args.dataDir,
            fetchSkillTree: args.fetchSkillTree,
            treeHash: source.treeHash,
          });

          const skillFilePath = path.resolve(sourceRootPath, source.entryPath);

          if (!isPathWithinDirectory(sourceRootPath, skillFilePath)) {
            throw new Error(
              `Injected skill entry path escapes tree: ${source.entryPath}`,
            );
          }

          const tree = await collectSkillTree({
            source,
            sourceRootPath,
            skillFilePath,
          });

          rememberCollectedTree(memoKey, tree);
          trees.push(tree);
        } catch (error) {
          logger.warn(
            {
              name: source.name,
              treeHash: source.treeHash,
              sourceType: source.sourceType,
              reason:
                error instanceof Error && error.message.trim().length > 0
                  ? error.message
                  : "Unable to pull injected skill tree",
            },
            "Failed to pull required injected skill tree",
          );
          throw error;
        }

        continue;
      }

      localSources.push(source);
    }

    const collectLocal = args.collectLocalTree ?? collectLocalSkillSource;

    const useMemo =
      args.useLocalSkillTreeMemo ?? args.collectLocalTree === undefined;

    let nextLocalIndex = 0;

    const workerCount = Math.min(
      LOCAL_SKILL_COLLECTION_CONCURRENCY,
      localSources.length,
    );

    const localResults: (CollectedSkillTree | null)[] = new Array(
      localSources.length,
    ).fill(null);

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const index = nextLocalIndex;
          nextLocalIndex += 1;

          const source = localSources[index];

          if (source === undefined) {
            return;
          }

          try {
            const memoKey = `${source.kind}\0${source.sourceRootPath}\0${source.name}`;

            const signature = useMemo
              ? await localSkillSourceSignature(source)
              : null;

            const cached =
              useMemo && signature !== null
                ? localSkillTreeMemo.get(memoKey)
                : undefined;

            if (cached !== undefined && cached.signature === signature) {
              localResults[index] = toCollectedSkillTree(source, cached.tree);
              continue;
            }

            const collection = await collectLocal(source);
            const decoded = decodeLocalSkillCollection(collection);

            if (useMemo && signature !== null) {
              if (localSkillTreeMemo.size >= MAX_LOCAL_SKILL_MEMO_ENTRIES) {
                const oldestKey = localSkillTreeMemo.keys().next().value;

                if (oldestKey !== undefined) {
                  localSkillTreeMemo.delete(oldestKey);
                }
              }

              localSkillTreeMemo.set(memoKey, {
                signature,
                tree: decoded,
              });
            }

            localResults[index] = toCollectedSkillTree(source, decoded);
          } catch (error) {
            logger.warn(
              {
                name: source.name,
                sourceRootPath: source.sourceRootPath,
                sourceType: source.sourceType,
                reason:
                  error instanceof Error && error.message.trim().length > 0
                    ? error.message
                    : "Unable to stage injected skill",
              },
              "Skipping injected skill during staging",
            );
          }
        }
      }),
    );

    for (const tree of localResults) {
      if (tree !== null) {
        trees.push(tree);
      }
    }
  } finally {
    unmarkActiveSkillTreeStages(args.dataDir, stagedTreeHashes);

    if (pulledStoredTree) {
      scheduleSkillStoreGc(args.dataDir, logger);
    }
  }

  const sortedTrees = trees.sort(sortTreesByName);

  if (sortedTrees.length === 0) {
    return {
      catalogHash: EMPTY_SKILL_CATALOG_HASH,
      skillRoots: [],
      stagedSkillsPath: null,
    };
  }

  const catalogHash = hashCollectedTrees(sortedTrees);

  const stageRootPath = await writeStageRootOnce({
    catalogHash,
    dataDir: args.dataDir,
    trees: sortedTrees,
  });

  return {
    catalogHash,
    skillRoots: buildSkillRoots({
      catalogHash,
      stageRootPath,
      trees: sortedTrees,
    }),
    stagedSkillsPath: path.join(stageRootPath, "skills"),
  };
}

export async function cleanupInjectedSkillStagingDirs(
  args: CleanupInjectedSkillStagingDirsArgs,
): Promise<void> {
  const stagingRootPath = resolveStagingRootPath(args.dataDir);
  const keep = new Set(args.keepCatalogHashes);
  let entries: Dirent[];

  try {
    entries = await fs.readdir(stagingRootPath, { withFileTypes: true });
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) {
      return;
    }

    throw error;
  }

  const logger = args.logger ?? createNoopLogger();
  await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(stagingRootPath, entry.name);

      if (entry.name.startsWith(".tmp-")) {
        let mtimeMs: number;

        try {
          mtimeMs = (await fs.stat(entryPath)).mtimeMs;
        } catch (error) {
          if (isFsErrorWithCode(error, "ENOENT")) {
            return;
          }

          throw error;
        }

        if (Date.now() - mtimeMs < STALE_TEMP_STAGING_DIR_AGE_MS) {
          return;
        }

        await fs.rm(entryPath, { recursive: true, force: true });

        return;
      }

      if (!entry.isDirectory()) {
        await fs.rm(entryPath, { recursive: true, force: true });

        return;
      }

      if (keep.has(entry.name)) {
        return;
      }

      logger.debug(
        {
          catalogHash: entry.name,
          stagingRootPath,
        },
        "Removing unused injected skill staging directory",
      );
      await fs.rm(entryPath, {
        recursive: true,
        force: true,
      });
    }),
  );
}
