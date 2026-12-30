import { mkdir, open, readFile, rm, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  parseManagedFileKey,
  PROMPT_ATTACHMENT_MAX_BYTES,
  type ClientTurnRequestId,
  type PromptInput,
} from "@omnyo/domain";
import { resolveContainedPath } from "@omnyo/process-utils";
import { portableFilename } from "@omnyo/process-utils/file-transfer";
import {
  CommandDispatchError,
  type CommandDispatchOptions,
} from "../command-dispatch-support.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { stageManagedFile } from "../managed-files.js";
import type { FetchedProjectAttachment } from "../project-attachments.js";

type AttachmentPromptInput = Extract<
  PromptInput,
  { type: "localFile" | "localImage" }
>;

const STAGED_ATTACHMENT_MODE = 0o600;

const MAX_IN_FLIGHT_ATTACHMENTS = 4;

export interface StagedPromptImage {
  path: string;
  bytes: Uint8Array;
  readyAtMs: number;
  ticket?: string;
}

interface StagePromptAttachmentsArgs {
  fetchProjectAttachment: CommandDispatchOptions["fetchProjectAttachment"];
  input: PromptInput[];
  onImageStaged?: (image: StagedPromptImage) => void;
  projectId: string;
  requestId: ClientTurnRequestId;
  threadStorageRootPath: string;
  threadId: string;
}

interface StagePromptAttachmentGroupsArgs extends Omit<
  StagePromptAttachmentsArgs,
  "input"
> {
  inputGroups: PromptInput[][];
}

interface StageAttachmentArgs {
  attachment: AttachmentPromptInput;
  createdPaths: string[];
  stagedPaths: ReadonlySet<string>;
  stagingDir: string;
}

interface StagedPromptAttachments {
  cleanup: () => Promise<void>;
  input: PromptInput[];
}

interface StagedPromptAttachmentGroups {
  cleanup: () => Promise<void>;
  inputGroups: PromptInput[][];
}

type AttachmentDownloadResult =
  | { status: "fulfilled"; value: FetchedProjectAttachment }
  | { status: "rejected"; reason: unknown };

function pathLooksRuntimeReadable(rawPath: string): boolean {
  return (
    path.isAbsolute(rawPath) ||
    path.win32.isAbsolute(rawPath) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(rawPath)
  );
}

function shouldStageAttachment(
  input: PromptInput,
): input is AttachmentPromptInput {
  if (input.type !== "localFile" && input.type !== "localImage") {
    return false;
  }

  return !pathLooksRuntimeReadable(input.path);
}

function attachmentName(attachment: AttachmentPromptInput): string {
  return attachment.type === "localFile" && attachment.name
    ? attachment.name
    : attachment.path;
}

function attachmentFetchErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expectedAttachmentSizeBytes(
  attachment: AttachmentPromptInput,
): number | undefined {
  return attachment.type === "localFile" ? attachment.sizeBytes : undefined;
}

function validateFetchedAttachmentSize(
  attachment: AttachmentPromptInput,
  bytes: Uint8Array,
): void {
  const expectedSizeBytes = expectedAttachmentSizeBytes(attachment);

  if (
    expectedSizeBytes !== undefined &&
    bytes.byteLength !== expectedSizeBytes
  ) {
    throw new CommandDispatchError(
      "attachment_unavailable",
      `Attachment ${attachment.path} size mismatch: expected ${expectedSizeBytes} bytes, received ${bytes.byteLength}`,
    );
  }

  if (bytes.byteLength > PROMPT_ATTACHMENT_MAX_BYTES) {
    throw new CommandDispatchError(
      "attachment_unavailable",
      `Attachment ${attachment.path} exceeds ${PROMPT_ATTACHMENT_MAX_BYTES} byte limit`,
    );
  }
}

export function requireContainedPath(
  rootPath: string,
  candidatePath: string,
  message: string,
): string {
  const resolved = resolveContainedPath({
    rootPath,
    candidatePath,
  });

  if (!resolved) {
    throw new CommandDispatchError("invalid_path", message);
  }

  return resolved;
}

function resolveStagingDir(args: StagePromptAttachmentGroupsArgs): string {
  const threadDir = requireContainedPath(
    args.threadStorageRootPath,
    path.join(args.threadStorageRootPath, args.threadId),
    "Attachment staging path escapes the thread storage root",
  );

  return requireContainedPath(
    args.threadStorageRootPath,
    path.join(threadDir, "Attachments"),
    "Attachment staging path escapes the thread storage root",
  );
}

async function hasContents(
  filePath: string,
  bytes: Uint8Array,
): Promise<boolean> {
  if ((await stat(filePath)).size !== bytes.byteLength) return false;

  return (await readFile(filePath)).equals(bytes);
}

async function writeStagedAttachment(
  args: StageAttachmentArgs,
  bytes: Uint8Array,
): Promise<string> {
  const name = attachmentName(args.attachment);

  for (let suffix = 1; ; suffix += 1) {
    const candidate = path.join(
      args.stagingDir,
      portableFilename(name, suffix === 1 ? "" : `-${suffix}`),
    );

    if (args.stagedPaths.has(candidate)) continue;

    let file;

    try {
      file = await open(candidate, "wx", STAGED_ATTACHMENT_MODE);
    } catch (error) {
      if (!isFsErrorWithCode(error, "EEXIST")) throw error;

      if (await hasContents(candidate, bytes)) return candidate;
      continue;
    }

    args.createdPaths.push(candidate);

    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }

    return candidate;
  }
}

async function cleanupStagedAttachments(
  stagingDir: string,
  stagedPaths: readonly string[],
): Promise<void> {
  await Promise.all(
    stagedPaths.map((stagedPath) =>
      rm(stagedPath, { force: true, recursive: false }),
    ),
  );
  await rmdir(stagingDir).catch(() => undefined);
}

async function fetchAttachment(
  args: StagePromptAttachmentGroupsArgs,
  attachment: AttachmentPromptInput,
): Promise<FetchedProjectAttachment> {
  const expectedSizeBytes = expectedAttachmentSizeBytes(attachment);

  if (
    expectedSizeBytes !== undefined &&
    expectedSizeBytes > PROMPT_ATTACHMENT_MAX_BYTES
  ) {
    throw new CommandDispatchError(
      "attachment_unavailable",
      `Attachment ${attachment.path} exceeds ${PROMPT_ATTACHMENT_MAX_BYTES} byte limit`,
    );
  }

  let fetched: FetchedProjectAttachment;

  try {
    fetched = await args.fetchProjectAttachment({
      expectedSizeBytes,
      maxBytes: PROMPT_ATTACHMENT_MAX_BYTES,
      projectId: args.projectId,
      threadId: args.threadId,
      path: attachment.path,
    });
  } catch (error) {
    throw new CommandDispatchError(
      "attachment_unavailable",
      `Failed to fetch attachment ${attachment.path}: ${attachmentFetchErrorMessage(error)}`,
    );
  }

  validateFetchedAttachmentSize(attachment, fetched.bytes);

  return fetched;
}

export async function stagePromptAttachments(
  args: StagePromptAttachmentsArgs,
): Promise<StagedPromptAttachments> {
  const staged = await stagePromptAttachmentGroups({
    ...args,
    inputGroups: [args.input],
  });

  return {
    cleanup: staged.cleanup,
    input: staged.inputGroups[0] ?? args.input,
  };
}

export async function stagePromptAttachmentGroups(
  args: StagePromptAttachmentGroupsArgs,
): Promise<StagedPromptAttachmentGroups> {
  if (
    !args.inputGroups.some((inputGroup) =>
      inputGroup.some(shouldStageAttachment),
    )
  ) {
    return {
      cleanup: async () => undefined,
      inputGroups: args.inputGroups,
    };
  }

  const stagingDir = resolveStagingDir(args);
  await mkdir(stagingDir, { recursive: true });

  const createdPaths: string[] = [];

  try {
    const stagedPaths = new Set<string>();
    const inputGroups = args.inputGroups.map((group) => [...group]);

    for (const group of inputGroups) {
      for (const [index, item] of group.entries()) {
        if (!shouldStageAttachment(item)) continue;
        const ref = parseManagedFileKey(item.path);

        if (!ref) continue;

        if (ref.threadId !== args.threadId || item.type !== "localFile")
          throw new CommandDispatchError(
            "attachment_unavailable",
            "The attachment belongs to another chat.",
          );

        const path = await stageManagedFile({
          ...ref,
          threadStorageRootPath: args.threadStorageRootPath,
          name: item.name ?? "attachment",
          openSource: async () => {
            throw new CommandDispatchError(
              "attachment_unavailable",
              "The local attachment changed. Reattach and retry.",
            );
          },
        });

        group[index] = { ...item, path };
      }
    }

    const attachments = inputGroups
      .flatMap((group) =>
        group.flatMap((attachment, index) =>
          shouldStageAttachment(attachment)
            ? [{ attachment, group, index }]
            : [],
        ),
      )
      .values();

    const inFlight: Array<{
      attachment: AttachmentPromptInput;
      group: PromptInput[];
      index: number;
      fetched: Promise<AttachmentDownloadResult>;
    }> = [];

    let downloadFailed = false;

    function enqueueDownload(): void {
      if (downloadFailed) return;
      const next = attachments.next();

      if (next.done) return;
      const { attachment } = next.value;

      const fetched = fetchAttachment(args, attachment).then(
        (value) => ({ status: "fulfilled", value }) as const,
        (reason: unknown) => {
          downloadFailed = true;

          return { status: "rejected", reason } as const;
        },
      );

      inFlight.push({ ...next.value, fetched });
    }

    for (let index = 0; index < MAX_IN_FLIGHT_ATTACHMENTS; index += 1) {
      enqueueDownload();
    }

    for (let pending = inFlight.shift(); pending; pending = inFlight.shift()) {
      const { attachment, group, index, fetched } = pending;
      const result = await fetched;

      if (result.status === "rejected") throw result.reason;
      const { bytes, imageTicket } = result.value;

      const stagedPath = await writeStagedAttachment(
        { attachment, createdPaths, stagedPaths, stagingDir },
        bytes,
      );

      group[index] = { ...attachment, path: stagedPath };
      stagedPaths.add(stagedPath);

      if (attachment.type === "localImage") {
        args.onImageStaged?.({
          path: attachment.path,
          bytes,
          readyAtMs: Date.now(),
          ...(imageTicket === undefined ? {} : { ticket: imageTicket }),
        });
      }

      enqueueDownload();
    }

    return {
      cleanup: () => cleanupStagedAttachments(stagingDir, createdPaths),
      inputGroups,
    };
  } catch (error) {
    await cleanupStagedAttachments(stagingDir, createdPaths);
    throw error;
  }
}
