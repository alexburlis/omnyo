import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface AtomicWriteOptions {
  mode?: number;
  mkdirMode?: number;
  ensureDir?: boolean;
  sync?: boolean;
}

export interface AtomicJsonOptions extends AtomicWriteOptions {
  pretty?: boolean;
  trailingNewline?: boolean;
}

export async function writeAtomicFile(
  targetPath: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const mode = options.mode ?? 0o600;
  const directory = dirname(targetPath);

  if (options.ensureDir || options.mkdirMode !== undefined) {
    await mkdir(directory, {
      recursive: true,
      ...(options.mkdirMode !== undefined ? { mode: options.mkdirMode } : {}),
    });
  }

  const temporaryPath = join(
    directory,
    `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`,
  );

  try {
    if (options.sync) {
      const file = await open(temporaryPath, "wx", mode);

      try {
        await file.writeFile(content, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
    } else {
      await writeFile(temporaryPath, content, {
        encoding: "utf8",
        mode,
        flag: "wx",
      });
    }

    await rename(temporaryPath, targetPath);

    if (options.sync) {
      const parent = await open(directory, "r");

      try {
        await parent.sync();
      } finally {
        await parent.close();
      }
    }
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function writeAtomicJson(
  targetPath: string,
  value: unknown,
  options: AtomicJsonOptions = {},
): Promise<void> {
  const body = options.pretty
    ? JSON.stringify(value, null, 2)
    : JSON.stringify(value);

  const content = options.trailingNewline ? `${body}\n` : body;

  await writeAtomicFile(targetPath, content, options);
}
