import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function syncDirectory(target: string): Promise<void> {
  if (process.platform === "win32") return;

  const directory = await fs.open(target, "r");

  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

export async function atomicWrite(
  target: string,
  value: unknown,
  options?: { dirMode?: number; temporaryPath?: string },
): Promise<void> {
  const parent = path.dirname(target);
  await fs.mkdir(parent, {
    recursive: true,
    ...(options?.dirMode === undefined ? {} : { mode: options.dirMode }),
  });
  const temporary = options?.temporaryPath ?? `${target}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporary, "wx", 0o600);

  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }

  await fs.rename(temporary, target);
  await syncDirectory(parent);
}
