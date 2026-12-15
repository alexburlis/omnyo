import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import {
  execPortableFile,
  inspectDirectoryProcesses,
} from "@omnyo/process-utils";
import { z } from "zod";
import { claudeSessionRoot } from "./claude-profiles.js";
import type { CommandOf } from "./command-dispatch-support.js";

type Sessions = NonNullable<
  CommandOf<"thread.storage.delete">["nativeSessions"]
>;

async function checkedPath(target: string, directory = false) {
  const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (!stat) return null;

  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    (await fs.realpath(target)) !== target
  ) {
    throw new Error("Unsafe native session path");
  }

  return stat;
}

async function requireIdle(target: string) {
  if ((await inspectDirectoryProcesses(target)).kind !== "idle")
    throw new Error("Native session may still be in use");
}

async function verifyTranscript(file: string, id: string) {
  const stream = createReadStream(file);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let owned = false;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;

      const row = JSON.parse(line) as {
        sessionId?: unknown;
        entrypoint?: unknown;
      };

      if (row.sessionId !== undefined && row.sessionId !== id) return false;

      if (row.entrypoint !== undefined) {
        if (row.entrypoint !== "sdk-cli" && row.entrypoint !== "sdk-ts")
          return false;

        if (row.sessionId === id) owned = true;
      }
    }
  } catch {
    throw new Error("Cannot verify exclusive Claude SDK session ownership");
  } finally {
    lines.close();
    stream.destroy();
  }

  return owned;
}

async function removeClaudeSession(root: string, id: string) {
  const projects = path.join(root, "projects");

  if (!(await checkedPath(projects, true))) return;
  const matches: string[] = [];

  for (const project of await fs.readdir(projects, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const base = path.join(projects, project.name, id);

    if (await checkedPath(base + ".jsonl")) matches.push(base);
  }

  if (matches.length > 1) throw new Error("Ambiguous Claude transcript");
  const base = matches[0];

  if (!base) return;
  const file = base + ".jsonl";
  const before = await checkedPath(file);

  if (!before) return;

  if (!(await verifyTranscript(file, id))) return "preserved";

  const targets = [
    base,
    path.join(root, "session-env", id),
    path.join(root, "file-history", id),
    path.join(root, "tasks", id),
    path.join(root, "debug", id + ".txt"),
  ];

  const removable = [];

  for (const target of targets) {
    const directory = !target.endsWith(".txt");

    if (await checkedPath(target, directory)) {
      await requireIdle(target);
      removable.push({ target, directory });
    }
  }

  await requireIdle(file);
  const after = await checkedPath(file);

  if (
    !after ||
    after.dev !== before.dev ||
    after.ino !== before.ino ||
    after.ctimeMs !== before.ctimeMs
  )
    throw new Error("Claude transcript changed during cleanup");

  for (const { target, directory } of removable) {
    if (await checkedPath(target, directory))
      await fs.rm(target, { recursive: directory });
  }

  await fs.unlink(file);
}

async function verifyCodexOrigin(file: string, id: string) {
  const stream = createReadStream(file);

  const input = file.endsWith(".zst")
    ? stream.pipe(createZstdDecompress())
    : stream;

  const onError = () => input.destroy(new Error("Cannot read Codex rollout"));

  if (input !== stream) stream.on("error", onError);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let owned = false;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;

      const row = JSON.parse(line) as {
        type?: string;
        payload?: { id?: string; originator?: string; source?: string };
      };

      if (typeof row.type !== "string") return false;

      if (row.type !== "session_meta") {
        if (!owned) return false;
        continue;
      }

      const meta = row.payload;

      if (
        meta?.id !== id ||
        (meta.originator !== "omnyo" && meta.originator !== "bb") ||
        (meta.source !== undefined && meta.source !== "vscode")
      )
        return false;
      owned = true;
    }
  } catch {
    throw new Error("Cannot verify Codex session origin");
  } finally {
    lines.close();
    input.destroy();
    stream.destroy();
  }

  return owned;
}

export async function codexRolloutPaths(root: string, id: string) {
  const state = path.join(root, "state_5.sqlite");

  if (!(await checkedPath(state)))
    throw new Error("Missing Codex session index");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(state, { readOnly: true });

  try {
    const row = db
      .prepare("SELECT source, rollout_path FROM threads WHERE id = ?")
      .get(id);

    if (!row) return null;

    if (row.source !== "vscode") return "preserved" as const;

    if (typeof row.rollout_path !== "string")
      throw new Error("Unexpected Codex session source");
    const file = row.rollout_path;
    const relative = path.relative(root, file);

    if (
      !["sessions", "archived_sessions"].includes(
        relative.split(path.sep)[0]!,
      ) ||
      ![id + ".jsonl", id + ".jsonl.zst"].some((suffix) =>
        path.basename(file).endsWith("-" + suffix),
      )
    )
      throw new Error("Unexpected Codex rollout location");

    const plain = file.endsWith(".zst") ? file.slice(0, -4) : file;

    return [plain, plain + ".zst"] as const;
  } finally {
    db.close();
  }
}

export async function codexRollout(paths: readonly [string, string]) {
  const [plain, compressed] = await Promise.all(
    paths.map((file) => checkedPath(file)),
  );

  if (plain && compressed) throw new Error("Ambiguous Codex rollout");

  if (plain) return { file: paths[0], stat: plain };

  if (compressed) return { file: paths[1], stat: compressed };

  return null;
}

async function verifyCodexRollout(root: string, id: string) {
  const paths = await codexRolloutPaths(root, id);

  if (!paths || paths === "preserved") return paths;
  const before = await codexRollout(paths);

  if (!before) throw new Error("Missing Codex rollout");

  if (!(await verifyCodexOrigin(before.file, id))) return "preserved" as const;
  await requireIdle(before.file);

  const [after, current] = await Promise.all([
    codexRollout(paths),
    codexRolloutPaths(root, id),
  ]);

  if (
    !after ||
    after.file !== before.file ||
    after.stat.dev !== before.stat.dev ||
    after.stat.ino !== before.stat.ino ||
    after.stat.ctimeMs !== before.stat.ctimeMs ||
    current?.[0] !== paths[0]
  )
    throw new Error("Codex rollout changed during cleanup");

  return paths;
}

export async function removeNativeSessions(
  sessions: Sessions,
  dataDir: string,
  home = os.homedir(),
  env = process.env,
) {
  let preserved = 0;

  async function runCodex(id: string) {
    try {
      await execPortableFile("codex", ["delete", "--force", id], {
        cwd: home,
        env,
        maxBuffer: 64 * 1024,
        timeout: 15_000,
      });
    } catch {
      throw new Error("Codex native session cleanup failed");
    }
  }

  for (const id of sessions.sessionIds) {
    z.uuid().parse(id);

    if (sessions.providerId === "claude-code") {
      const root = sessions.claudeProfileId
        ? await claudeSessionRoot(dataDir, sessions.claudeProfileId, env)
        : env.CLAUDE_CONFIG_DIR;

      if (
        (await removeClaudeSession(root || path.join(home, ".claude"), id)) ===
        "preserved"
      )
        preserved++;
    } else if (sessions.providerId === "codex") {
      const root = env.CODEX_HOME || path.join(home, ".codex");

      const paths = await verifyCodexRollout(root, id);

      if (!paths) continue;

      if (paths === "preserved") {
        preserved++;
        continue;
      }

      await runCodex(id);

      const [indexed, remaining] = await Promise.all([
        codexRolloutPaths(root, id),
        codexRollout(paths),
      ]);

      if (indexed || remaining)
        throw new Error("Codex retained the deleted session");
    }
  }

  return { preserved };
}
