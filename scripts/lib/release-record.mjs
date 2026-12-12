import { randomUUID } from "node:crypto";
import { link, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function syncPath(path) {
  const file = await open(path, "r");

  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function writeAtomicRecord(
  path,
  text,
  { exclusive = false } = {},
) {
  const temp = `${path}.${randomUUID()}.tmp`;

  try {
    await writeFile(temp, text, { flag: "wx", mode: 0o600, flush: true });

    if (exclusive) {
      await link(temp, path);
    } else {
      await rename(temp, path);
    }

    await syncPath(dirname(path));
  } finally {
    await rm(temp, { force: true });
  }
}
