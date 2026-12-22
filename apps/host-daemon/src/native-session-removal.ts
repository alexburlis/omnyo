import { createReadStream, type Stats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { finished, pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import { execPortableFile } from "@omnyo/process-utils";
import { checkedPath, requireIdle } from "./native-session-path.js";
import { removeAntigravitySessions } from "./antigravity-session-removal.js";
import { resolveCodexHome } from "@omnyo/config/codex-home";
import { z } from "zod";
import { claudeSessionRoot } from "./claude-profiles.js";
import type { CommandOf } from "./command-dispatch-support.js";

type Sessions = NonNullable<
  CommandOf<"thread.storage.delete">["nativeSessions"]
>;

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

function sameIdentity(before: Stats, after: Stats | null) {
  return (
    after !== null &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.ctimeMs === after.ctimeMs &&
    before.mtimeMs === after.mtimeMs &&
    before.size === after.size
  );
}

async function inspectClaudeSession(root: string, id: string) {
  const projects = path.join(root, "projects");
  const matches: Array<{ file: string; stat: Stats }> = [];

  const targets = [
    { path: path.join(root, "session-env", id), directory: true },
    { path: path.join(root, "file-history", id), directory: true },
    { path: path.join(root, "tasks", id), directory: true },
    { path: path.join(root, "debug", id + ".txt"), directory: false },
  ];

  if (await checkedPath(projects, true)) {
    for (const project of await fs.readdir(projects, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const base = path.join(projects, project.name, id);
      const file = base + ".jsonl";
      const stat = await checkedPath(file);

      if (stat) matches.push({ file, stat });
      targets.push({ path: base, directory: true });
    }
  }

  if (matches.length > 1) throw new Error("Ambiguous Claude transcript");
  const transcript = matches[0];
  const removable = [];

  for (const target of targets) {
    const stat = await checkedPath(target.path, target.directory);

    if (!stat) continue;

    if (
      !transcript ||
      (target.path.startsWith(projects + path.sep) &&
        target.path + ".jsonl" !== transcript.file)
    )
      throw new Error("Claude companions remain without a matching transcript");

    removable.push({ ...target, stat });
  }

  return { transcript, removable };
}

async function removeClaudeSession(root: string, id: string) {
  const { transcript, removable } = await inspectClaudeSession(root, id);

  if (!transcript) return;
  const { file, stat } = transcript;

  if (!(await verifyTranscript(file, id))) return "preserved";

  async function requireOriginalTranscript() {
    if (!sameIdentity(stat, await checkedPath(file)))
      throw new Error("Claude transcript changed during cleanup");
  }

  async function requireOriginalCompanion(target: (typeof removable)[number]) {
    if (
      !sameIdentity(
        target.stat,
        await checkedPath(target.path, target.directory),
      )
    )
      throw new Error("Claude companion changed during cleanup");
  }

  for (const target of removable) await requireIdle(target.path);
  await requireIdle(file);
  await requireOriginalTranscript();

  for (const target of removable) await requireOriginalCompanion(target);

  for (const target of removable) {
    await requireIdle(target.path);
    await requireOriginalTranscript();
    await requireOriginalCompanion(target);
    await fs.rm(target.path, { recursive: target.directory });
  }

  await requireIdle(file);
  const remaining = await inspectClaudeSession(root, id);

  if (remaining.removable.length > 0)
    throw new Error("Claude companions remain after cleanup");

  if (
    remaining.transcript?.file !== file ||
    !sameIdentity(stat, remaining.transcript.stat)
  )
    throw new Error("Claude transcript changed during cleanup");
  await requireOriginalTranscript();
  await fs.unlink(file);
}

async function requireCompleteRolloutFrame(file: string) {
  const handle = await fs.open(file, "r");

  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(5);

    async function read(offset: number, count: number) {
      if ((await handle.read(header, 0, count, offset)).bytesRead !== count)
        throw new Error("Cannot verify Codex session origin");
    }

    await read(0, 5);

    if (header.readUInt32LE(0) !== 0xfd2fb528)
      throw new Error("Cannot verify Codex session origin");
    const flags = header.readUInt8(4);
    const single = (flags & 32) !== 0;
    const dict = flags & 3;
    const content = flags >>> 6;

    let pos =
      5 +
      (single ? 0 : 1) +
      (dict === 0 ? 0 : 1 << (dict - 1)) +
      (content === 0 ? Number(single) : 1 << content);

    for (let i = 0; i < 100_000; i++) {
      await read(pos, 3);
      const block = header.readUIntLE(0, 3);
      const type = (block >>> 1) & 3;

      if (type === 3) break;
      pos += 3 + (type === 1 ? 1 : block >>> 3);

      if (block & 1) {
        if (pos + (flags & 4 ? 4 : 0) === size) return;
        break;
      }
    }

    throw new Error("Cannot verify Codex session origin");
  } finally {
    await handle.close();
  }
}

async function verifyCodexOrigin(file: string, id: string) {
  if (file.endsWith(".zst")) await requireCompleteRolloutFrame(file);
  const stream = createReadStream(file);
  const decoder = file.endsWith(".zst") ? createZstdDecompress() : null;
  const input = decoder ?? stream;
  const complete = decoder ? pipeline(stream, decoder) : finished(stream);

  void complete.catch(() => undefined);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let owned = false;
  let foreign = false;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;

      const row = JSON.parse(line) as {
        type?: string;
        payload?: { id?: string; originator?: string; source?: string };
      };

      if (typeof row.type !== "string") {
        foreign = true;
        continue;
      }

      if (row.type !== "session_meta") {
        if (!owned) foreign = true;
        continue;
      }

      const meta = row.payload;

      if (
        meta?.id !== id ||
        (meta.originator !== "omnyo" && meta.originator !== "bb") ||
        (meta.source !== undefined && meta.source !== "vscode")
      )
        foreign = true;
      else owned = true;
    }

    await complete;

    return owned && !foreign;
  } catch {
    throw new Error("Cannot verify Codex session origin");
  } finally {
    lines.close();
    input.destroy();
    stream.destroy();
    await complete.catch(() => undefined);
  }
}

async function checkedSqlite(file: string) {
  const stat = await checkedPath(file);

  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if ((await checkedPath(file + suffix)) && !stat)
      throw new Error("Codex retained database sidecars without a database");
  }

  return stat;
}

const CODEX_PROJECTION_TABLES = [
  "thread_turns",
  "thread_items",
  "thread_history_projection_state",
  "thread_realtime_items",
] as const;

async function hasCodexProjection(root: string, id: string) {
  const file = path.join(root, "thread_history_1.sqlite");

  if (!(await checkedSqlite(file))) return false;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });

  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map(({ name }) => name),
    );

    if (!tables.has("thread_items"))
      throw new Error("Cannot verify the Codex history projection schema");

    return CODEX_PROJECTION_TABLES.some(
      (table) =>
        tables.has(table) &&
        db
          .prepare("SELECT 1 FROM " + table + " WHERE thread_id = ? LIMIT 1")
          .get(id) !== undefined,
    );
  } finally {
    db.close();
  }
}

async function hasCodexJsonlIndexEntry(
  file: string,
  key: "id" | "session_id",
  id: string,
) {
  const before = await checkedPath(file);

  if (!before) return false;

  if (before.size > 32 * 1024 * 1024)
    throw new Error("Codex session index exceeded the inspection bound");

  const stream = createReadStream(file);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let found = false;

  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      const value = (JSON.parse(line) as Record<string, unknown> | null)?.[key];

      if (typeof value !== "string")
        throw new Error("Unexpected Codex session index record");

      if (value.toLowerCase() === id.toLowerCase()) {
        found = true;
        break;
      }
    }
  } catch {
    throw new Error("Cannot verify Codex session index");
  } finally {
    lines.close();
    stream.destroy();
  }

  if (!sameIdentity(before, await checkedPath(file)))
    throw new Error("Codex session index changed during verification");

  return found;
}

function isCodexRollout(name: string, id: string) {
  return (
    name.startsWith("rollout-") &&
    [".jsonl", ".jsonl.zst"].some((extension) =>
      name.endsWith("-" + id + extension),
    )
  );
}

async function hasUnindexedCodexRollout(root: string, id: string) {
  const pending = ["sessions", "archived_sessions"].map((name) => ({
    dir: path.join(root, name),
    depth: 0,
  }));

  const deadline = performance.now() + 15_000;
  let inspected = 0;
  const canonicalId = id.toLowerCase();

  while (pending.length > 0) {
    const current = pending.pop()!;

    if (!(await checkedPath(current.dir, true))) continue;

    for await (const entry of await fs.opendir(current.dir)) {
      if (++inspected > 250_000 || performance.now() > deadline)
        throw new Error(
          "Codex rollout inventory exceeded the inspection bound",
        );

      if (isCodexRollout(entry.name.toLowerCase(), canonicalId)) return true;

      if (entry.isSymbolicLink())
        throw new Error("Unverified link in Codex rollouts");

      if (entry.isDirectory()) {
        if (current.depth >= 5)
          throw new Error("Unexpected Codex rollout directory layout");
        pending.push({
          dir: path.join(current.dir, entry.name),
          depth: current.depth + 1,
        });
      }
    }
  }

  return false;
}

async function requireNoCodexResidue(root: string, id: string) {
  if (await hasCodexProjection(root, id))
    throw new Error("Codex retained the session in its history projection");

  await requireNoCodexFiles(root, id);
}

async function requireNoCodexFiles(root: string, id: string) {
  if (
    (await hasCodexJsonlIndexEntry(
      path.join(root, "session_index.jsonl"),
      "id",
      id,
    )) ||
    (await hasCodexJsonlIndexEntry(
      path.join(root, "history.jsonl"),
      "session_id",
      id,
    )) ||
    (await hasUnindexedCodexRollout(root, id))
  )
    throw new Error(
      "Codex retained session files or history without an index entry",
    );
}

async function codexRolloutPaths(root: string, id: string) {
  const state = path.join(root, "state_5.sqlite");

  if (!(await checkedSqlite(state)))
    throw new Error("Missing Codex session index");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(state, { readOnly: true });

  try {
    const columns = new Set(
      db
        .prepare("PRAGMA table_info(threads)")
        .all()
        .map((row) => row.name),
    );

    const ownership = [
      "originator",
      "history_mode",
      "archived",
      "is_pinned",
      "updated_at_ms",
    ];

    const query = ownership.every((key) => columns.has(key))
      ? "SELECT source, rollout_path, originator, history_mode, archived, is_pinned, updated_at_ms FROM threads WHERE id = ?"
      : "SELECT source, rollout_path FROM threads WHERE id = ?";

    const row = db.prepare(query).get(id);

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

    const archivedRevision =
      row.history_mode === "paginated" &&
      (row.originator === "omnyo" || row.originator === "bb") &&
      row.archived === 1 &&
      row.is_pinned === 0 &&
      typeof row.updated_at_ms === "number" &&
      path.dirname(file) === path.join(root, "archived_sessions") &&
      isCodexRollout(path.basename(file), id)
        ? [row.originator, row.updated_at_ms, row.rollout_path].join(":")
        : null;

    return { paths: [plain, plain + ".zst"] as const, archivedRevision };
  } finally {
    db.close();
  }
}

async function codexRollout(paths: readonly [string, string]) {
  const [plain, compressed] = await Promise.all(
    paths.map((file) => checkedPath(file)),
  );

  if (plain && compressed) throw new Error("Ambiguous Codex rollout");

  if (plain) return { file: paths[0], stat: plain };

  if (compressed) return { file: paths[1], stat: compressed };

  return null;
}

async function verifyCodexRollout(root: string, id: string) {
  const indexed = await codexRolloutPaths(root, id);

  if (!indexed || indexed === "preserved") return indexed;
  const { paths, archivedRevision } = indexed;
  const before = await codexRollout(paths);

  if (!before) {
    const projected = await hasCodexProjection(root, id);

    if (archivedRevision !== null) {
      await requireNoCodexFiles(root, id);

      const [after, current] = await Promise.all([
        codexRollout(paths),
        codexRolloutPaths(root, id),
      ]);

      if (
        after ||
        !current ||
        current === "preserved" ||
        current.archivedRevision !== archivedRevision
      )
        throw new Error("Codex session changed during cleanup");

      return paths;
    }

    if (projected)
      throw new Error("Missing Codex rollout with retained history projection");

    throw new Error("Missing Codex rollout");
  }

  if (!(await verifyCodexOrigin(before.file, id))) return "preserved" as const;
  await requireIdle(before.file);

  const [after, current] = await Promise.all([
    codexRollout(paths),
    codexRolloutPaths(root, id),
  ]);

  if (
    !after ||
    after.file !== before.file ||
    !sameIdentity(before.stat, after.stat) ||
    current === "preserved" ||
    current?.paths[0] !== paths[0]
  )
    throw new Error("Codex rollout changed during cleanup");

  return paths;
}

const codexHomeQueues = new Map<string, Promise<unknown>>();

function serializeCodexHome<T>(
  root: string,
  action: () => Promise<T>,
): Promise<T> {
  const key = path.resolve(root);
  const previous = codexHomeQueues.get(key) ?? Promise.resolve();

  const next = previous.catch(() => undefined).then(action);
  codexHomeQueues.set(key, next);
  void next
    .finally(() => {
      if (codexHomeQueues.get(key) === next) codexHomeQueues.delete(key);
    })
    .catch(() => undefined);

  return next;
}

function formatCodexFailure(error: unknown): string {
  const details: string[] = [];

  if (typeof error === "object" && error !== null) {
    const record = error as {
      code?: unknown;
      signal?: unknown;
      killed?: unknown;
      errno?: unknown;
      treeTermination?: unknown;
    };

    if (typeof record.code === "number" || typeof record.code === "string")
      details.push(`code=${String(record.code).slice(0, 64)}`);

    if (typeof record.signal === "string" && record.signal)
      details.push(`signal=${record.signal.slice(0, 32)}`);

    if (typeof record.killed === "boolean")
      details.push(`killed=${record.killed}`);

    if (typeof record.errno === "number" || typeof record.errno === "string")
      details.push(`errno=${String(record.errno).slice(0, 32)}`);

    if (typeof record.treeTermination === "string" && record.treeTermination)
      details.push(`treeTermination=${record.treeTermination.slice(0, 64)}`);

    if (record.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
      details.push("bufferOverflow=true");
  }

  return details.length > 0
    ? `Codex native session cleanup failed (${details.join(", ")})`
    : "Codex native session cleanup failed";
}

export async function removeNativeSessions(
  sessions: Sessions,
  dataDir: string,
  home = os.homedir(),
  env = process.env,
  threadId?: string,
) {
  if (sessions.providerId === "acp-antigravity") {
    return removeAntigravitySessions({
      sessions,
      dataDir,
      home,
      env,
      threadId,
    });
  }

  const preservedSessionIds: string[] = [];

  async function runCodex(root: string, id: string) {
    try {
      await execPortableFile("codex", ["delete", "--force", id], {
        cwd: home,
        env: { ...env, CODEX_HOME: root },
        maxBuffer: 256 * 1024,
        timeout: 60_000,
      });
    } catch (error) {
      throw new Error(formatCodexFailure(error));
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
        preservedSessionIds.push(id);
    } else if (sessions.providerId === "codex") {
      const root = resolveCodexHome(home, env);

      if (!path.isAbsolute(root))
        throw new Error("Cannot verify a relative Codex home");

      const canonicalRoot = await fs.realpath(root).catch(() => root);

      await serializeCodexHome(canonicalRoot, async () => {
        const paths = await verifyCodexRollout(root, id);

        if (!paths) {
          await requireNoCodexResidue(root, id);

          return;
        }

        if (paths === "preserved") {
          preservedSessionIds.push(id);

          return;
        }

        await runCodex(root, id);

        const [indexed, remaining] = await Promise.all([
          codexRolloutPaths(root, id),
          codexRollout(paths),
        ]);

        if (indexed || remaining)
          throw new Error("Codex retained the deleted session");

        await requireNoCodexResidue(root, id);
      });
    } else {
      throw new Error(
        "Native session cleanup is unsupported for this provider",
      );
    }
  }

  const preserved = preservedSessionIds.length;

  return sessions.sessionIds.length > 1 && preserved > 0
    ? { preserved, preservedSessionIds }
    : { preserved };
}
