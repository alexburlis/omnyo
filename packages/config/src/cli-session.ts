import { randomUUID } from "node:crypto";
import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
  lstatSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { resolveProdDataDir } from "./runtime.js";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/u);

const sessionSchema = z
  .object({
    pid: z.number().int().positive(),
    threadId: id,
    projectId: id,
    environmentId: id,
    serverUrl: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/?$/u),
  })
  .strict();

function location(home: string, key: string) {
  const root = join(resolveProdDataDir({ homeDir: home }), "cli-sessions");

  return { root, file: join(root, z.uuid().parse(key) + ".json") };
}

function requirePrivate(path: string, directory: boolean) {
  const info = lstatSync(path);

  if (
    !(directory ? info.isDirectory() : info.isFile()) ||
    (process.getuid &&
      (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))
  ) {
    throw new Error("Unsafe CLI session binding");
  }
}

export function bindCliSession(
  context: {
    threadId: string;
    projectId: string;
    environmentId: string;
    serverUrl: string;
  },
  home = homedir(),
) {
  const data = sessionSchema.parse({ ...context, pid: process.pid });
  const key = randomUUID();
  const { root, file } = location(home, key);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  requirePrivate(root, true);
  writeFileSync(file, JSON.stringify(data), { flag: "wx", mode: 0o600 });

  return { key, release: () => unlinkSync(file) };
}

export function readCliSession(key: string, home = homedir()) {
  const { root, file } = location(home, key);
  requirePrivate(root, true);
  requirePrivate(file, false);
  const data = sessionSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  process.kill(data.pid, 0);

  return data;
}
