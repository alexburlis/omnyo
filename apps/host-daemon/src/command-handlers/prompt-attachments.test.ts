import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { managedFileKey, encodeClientTurnRequestIdNumber } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FetchProjectAttachment } from "../project-attachments.js";
import {
  stagePromptAttachmentGroups,
  stagePromptAttachments,
  type StagedPromptImage,
} from "./prompt-attachments.js";

const tempDirs: string[] = [];

async function stagingFixture() {
  const threadStorageRootPath = await mkdtemp(
    path.join(os.tmpdir(), "omnyo-prompt-attachments-"),
  );

  tempDirs.push(threadStorageRootPath);
  const threadId = "thread-1";

  return {
    args: {
      projectId: "project-1",
      requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
      threadId,
      threadStorageRootPath,
    },
    stagingDir: path.join(threadStorageRootPath, threadId, "Attachments"),
  };
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })),
  );
});

describe("prompt attachment staging", () => {
  it("verifies the staged working copy without buffering it via the legacy downloader", async () => {
    const { args, stagingDir } = await stagingFixture();
    const bytes = Buffer.from("managed contents");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const id = "file-1";
    const dir = path.join(stagingDir, id);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "file-clip.txt");
    await writeFile(file, bytes);
    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>();

    const input = [
      {
        type: "localFile" as const,
        name: "clip.txt",
        path: managedFileKey({
          threadId: args.threadId,
          hostId: "host_1",
          id,
          sha256,
          sizeBytes: bytes.length,
        }),
      },
    ];

    const staged = await stagePromptAttachments({
      ...args,
      input,
      fetchProjectAttachment,
    });

    expect(staged.input[0]).toMatchObject({ path: file });
    await staged.cleanup();
    expect(await readFile(file)).toEqual(bytes);
    await writeFile(file, "edited");
    await expect(
      stagePromptAttachments({ ...args, input, fetchProjectAttachment }),
    ).rejects.toThrow();
    expect(await readFile(file, "utf8")).toEqual("edited");
    expect(fetchProjectAttachment).not.toHaveBeenCalled();
  });

  it("overlaps bounded downloads across groups and stages files in input order", async () => {
    const { args, stagingDir } = await stagingFixture();
    const firstDownload = createDeferredPromise<void>();
    const remainingDownloads = createDeferredPromise<void>();
    const imageBytes = Buffer.from("first image");

    const fetchProjectAttachment = vi.fn<FetchProjectAttachment>(
      async ({ path: attachmentPath }) => {
        if (attachmentPath === "first/image.png") {
          await firstDownload.promise;

          return { bytes: imageBytes, imageTicket: "image-ticket" };
        }

        if (attachmentPath === "second/image.png") {
          return { bytes: Buffer.from("second image") };
        }

        await remainingDownloads.promise;

        return { bytes: Buffer.from(attachmentPath) };
      },
    );

    const onImageStaged = vi.fn<(image: StagedPromptImage) => void>();
    const absoluteImage = path.join(stagingDir, "already-local.png");

    const result = stagePromptAttachmentGroups({
      ...args,
      fetchProjectAttachment,
      onImageStaged,
      inputGroups: [
        [
          { type: "localImage", path: "first/image.png" },
          { type: "localImage", path: absoluteImage },
        ],
        [
          { type: "localFile", path: "third.txt" },
          { type: "localFile", path: "fourth.txt" },
          { type: "localImage", path: "second/image.png" },
          { type: "localFile", path: "fifth.txt" },
        ],
      ],
    });

    try {
      await vi.waitFor(() =>
        expect(fetchProjectAttachment).toHaveBeenCalledTimes(4),
      );
      expect(onImageStaged).not.toHaveBeenCalled();
      firstDownload.resolve();
      await vi.waitFor(() =>
        expect(fetchProjectAttachment).toHaveBeenCalledTimes(5),
      );
      await expect(
        readFile(path.join(stagingDir, "image.png"), "utf8"),
      ).resolves.toBe("first image");
      expect(onImageStaged).toHaveBeenCalledExactlyOnceWith({
        path: "first/image.png",
        bytes: imageBytes,
        readyAtMs: expect.any(Number),
        ticket: "image-ticket",
      });
    } finally {
      firstDownload.resolve();
      remainingDownloads.resolve();
    }

    const staged = await result;
    expect(staged.inputGroups).toEqual([
      [
        { type: "localImage", path: path.join(stagingDir, "image.png") },
        { type: "localImage", path: absoluteImage },
      ],
      [
        { type: "localFile", path: path.join(stagingDir, "third.txt") },
        { type: "localFile", path: path.join(stagingDir, "fourth.txt") },
        { type: "localImage", path: path.join(stagingDir, "image-2.png") },
        { type: "localFile", path: path.join(stagingDir, "fifth.txt") },
      ],
    ]);
    await expect(
      readFile(path.join(stagingDir, "image-2.png"), "utf8"),
    ).resolves.toBe("second image");
    expect(onImageStaged.mock.calls.map(([image]) => image.path)).toEqual([
      "first/image.png",
      "second/image.png",
    ]);
    await staged.cleanup();
  });

  it("removes its own files after an aborted fetch and ignores a late download", async () => {
    const { args, stagingDir } = await stagingFixture();
    const abortedDownload = createDeferredPromise<void>();
    const lateDownload = createDeferredPromise<void>();
    await mkdir(stagingDir, { recursive: true });
    await writeFile(path.join(stagingDir, "earlier.png"), "earlier.png");
    const onImageStaged = vi.fn<(image: StagedPromptImage) => void>();

    const result = stagePromptAttachments({
      ...args,
      fetchProjectAttachment: async ({ path: attachmentPath }) => {
        if (attachmentPath === "abort.txt") await abortedDownload.promise;

        if (attachmentPath === "late.png") await lateDownload.promise;

        return { bytes: Buffer.from(attachmentPath) };
      },
      input: [
        { type: "localImage", path: "earlier.png" },
        { type: "localImage", path: "staged.png" },
        { type: "localFile", path: "abort.txt" },
        { type: "localImage", path: "late.png" },
      ],
      onImageStaged,
    });

    try {
      await vi.waitFor(() => expect(onImageStaged).toHaveBeenCalledTimes(2));

      const rejection = expect(result).rejects.toMatchObject({
        code: "attachment_unavailable",
        message: "Failed to fetch attachment abort.txt: Download aborted",
      });

      abortedDownload.reject(
        new DOMException("Download aborted", "AbortError"),
      );
      await rejection;
    } finally {
      abortedDownload.resolve();
      lateDownload.resolve();
    }

    await expect(readdir(stagingDir)).resolves.toEqual(["earlier.png"]);
    expect(onImageStaged).toHaveBeenCalledTimes(2);
  });
});
