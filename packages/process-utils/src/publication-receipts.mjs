import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  publicationReceiptPath,
  withPublicationLock,
} from "./publication-retention.mjs";

export { publicationReceiptPath } from "./publication-retention.mjs";

const absent = (error) => error?.code === "ENOENT";

async function physicalDirectory(path) {
  const info = await lstat(path);

  if (!info.isDirectory() || (await realpath(path)) !== path)
    throw new Error("Publisher receipts require physical directories.");
}

export async function ensurePublicationReceiptRoot(root) {
  if (!isAbsolute(root) || resolve(root) !== root)
    throw new Error("Publisher receipt root must be exact and absolute.");

  try {
    await physicalDirectory(root);
  } catch (error) {
    if (!absent(error)) throw error;
    await ensurePublicationReceiptRoot(dirname(root));
    await mkdir(root, { mode: 0o700 }).catch((cause) => {
      if (cause.code !== "EEXIST") throw cause;
    });
    await physicalDirectory(root);
  }
}

async function existingReceipt(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);

  try {
    const info = await handle.stat();

    if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024)
      throw new Error("Publisher receipt is not a small private regular file.");

    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

export async function writePublicationReceipt(
  root,
  receipt,
  { writePrimary, validateAttempt, allowAttemptChange = false } = {},
) {
  const path = publicationReceiptPath(root, receipt);

  if (
    ![
      "queued",
      "running",
      "prepared",
      "reconciled",
      "complete",
      "failed",
      "ambiguous",
      "cancelled",
      "superseded",
    ].includes(receipt.status) ||
    (receipt.owner != null &&
      (!Number.isSafeInteger(receipt.owner.pid) || receipt.owner.pid <= 0)) ||
    (receipt.status === "complete" &&
      !Number.isFinite(Date.parse(receipt.completedAt)))
  )
    throw new Error("Publisher receipt state is invalid.");
  await ensurePublicationReceiptRoot(root);
  await ensurePublicationReceiptRoot(dirname(path));

  return withPublicationLock(
    dirname(path),
    async () => {
      await validateAttempt?.();

      const previous = await existingReceipt(path).catch((error) => {
        if (absent(error)) return null;
        throw error;
      });

      if (
        previous !== null &&
        (previous.kind !== "omnyo-publisher-receipt" ||
          previous.schema !== 1 ||
          previous.id !== receipt.id ||
          previous.sourceCommit !== receipt.sourceCommit ||
          previous.version !== receipt.version)
      )
        throw new Error(
          "Publisher receipt identity conflicts with its existing record.",
        );
      const attempt = receipt.publicationAttempt ?? null;

      if (
        previous?.attempt != null &&
        previous.attempt !== attempt &&
        !allowAttemptChange
      )
        throw new Error(
          "Publisher receipt belongs to a newer release attempt.",
        );

      const record = {
        schema: 1,
        kind: "omnyo-publisher-receipt",
        id: receipt.id,
        sourceCommit: receipt.sourceCommit,
        version: receipt.version,
        status: receipt.status,
        owner: receipt.owner ?? null,
        completedAt: receipt.completedAt ?? null,
        attempt,
      };

      const completed = receipt.status === "complete" && receipt.owner == null;

      if (completed) await writePrimary?.();
      const pending = path + ".pending-" + randomUUID();

      try {
        const file = await open(pending, "wx", 0o600);

        try {
          await file.writeFile(JSON.stringify(record) + "\n");
          await file.sync();
        } finally {
          await file.close();
        }

        await rename(pending, path);
        const directory = await open(dirname(path), "r");

        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      } finally {
        await rm(pending, { force: true });
      }

      if (!completed) await writePrimary?.();

      return path;
    },
    60000,
  );
}
