import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { zstdCompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  execPortableFile,
  inspectDirectoryProcesses,
} from "@omnyo/process-utils";
import { removeNativeSessions } from "./native-session-removal.js";

vi.mock("@omnyo/process-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/process-utils")>()),
  execPortableFile: vi.fn(),
  inspectDirectoryProcesses: vi.fn(),
}));

let home: string;

const id = randomUUID();

const other = randomUUID();

const env = { PATH: "" };

const execute = vi.mocked(execPortableFile);

beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-retention-")),
  );
  vi.mocked(inspectDirectoryProcesses).mockResolvedValue({ kind: "idle" });
});

afterEach(async () => {
  vi.resetAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

function clean(providerId: "codex" | "claude-code", sessionId: string = id) {
  return removeNativeSessions(
    { providerId, sessionIds: [sessionId] },
    home,
    home,
    env,
  );
}

async function transcript(sessionId: string, entrypoint = "sdk-ts") {
  const base = path.join(home, ".claude", "projects", "project", sessionId);
  await fs.mkdir(path.join(base, "subagents"), { recursive: true });
  await fs.writeFile(
    base + ".jsonl",
    JSON.stringify({ sessionId, entrypoint }) + "\n",
  );

  return base;
}

it("removes the exact Claude SDK transcript and companions, preserving CLI siblings on retry", async () => {
  const base = await transcript(id);
  const sibling = await transcript(other, "cli");
  await clean("claude-code");
  await clean("claude-code");
  await expect(fs.stat(base)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(base + ".jsonl")).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect((await fs.stat(sibling + ".jsonl")).isFile()).toBe(true);
  expect((await fs.stat(sibling)).isDirectory()).toBe(true);
});

it.each(["replacement", "recreated", "new", "busy"] as const)(
  "holds Claude cleanup when a companion is %s during the first removal",
  async (change) => {
    const base = await transcript(id);
    const root = path.join(home, ".claude");
    const first = path.join(root, "session-env", id);

    const late =
      change === "new"
        ? path.join(root, "tasks", id)
        : change === "recreated"
          ? first
          : base;

    await fs.mkdir(first, { recursive: true });

    const remove = fs.rm;

    const spy = vi
      .spyOn(fs, "rm")
      .mockImplementationOnce(async (target, options) => {
        expect(target).toBe(first);
        await remove(target, options);

        if (change === "busy") {
          vi.mocked(inspectDirectoryProcesses).mockImplementation(
            async (file) =>
              file === base
                ? { kind: "busy", message: "in use" }
                : { kind: "idle" },
          );

          return;
        }

        if (change === "replacement") await fs.rename(base, base + "-original");
        await fs.mkdir(late, { recursive: true });
        await fs.writeFile(path.join(late, "marker"), "new work");
      });

    try {
      await expect(clean("claude-code")).rejects.toThrow(
        change === "busy" ? "in use" : "Claude companion",
      );
      await expect(fs.stat(base + ".jsonl")).resolves.toBeDefined();

      if (change === "busy")
        await expect(
          fs.stat(path.join(base, "subagents")),
        ).resolves.toBeDefined();
      else
        await expect(
          fs.readFile(path.join(late, "marker"), "utf8"),
        ).resolves.toBe("new work");
    } finally {
      spy.mockRestore();
    }
  },
);

it("refuses a busy or mixed-owner transcript and unsafe paths", async () => {
  const base = await transcript(id);
  vi.mocked(inspectDirectoryProcesses).mockResolvedValueOnce({
    kind: "busy",
    message: "busy",
  });
  await expect(clean("claude-code")).rejects.toThrow("in use");
  await fs.appendFile(
    base + ".jsonl",
    JSON.stringify({ sessionId: id, entrypoint: "cli" }),
  );
  await expect(clean("claude-code")).resolves.toEqual({ preserved: 1 });
  await expect(clean("claude-code", "../other")).rejects.toThrow();
  expect((await fs.stat(base)).isDirectory()).toBe(true);
  expect(execute).not.toHaveBeenCalled();
});

it("does not follow a linked Claude transcript", async () => {
  const sibling = await transcript(other);
  await fs.symlink(
    sibling + ".jsonl",
    path.join(path.dirname(sibling), id + ".jsonl"),
  );
  await expect(clean("claude-code")).rejects.toThrow("Unsafe");
  expect((await fs.stat(sibling + ".jsonl")).isFile()).toBe(true);
});

it("delegates exact UUID deletion to Codex and requires index removal", async () => {
  const root = path.join(home, ".codex");
  await fs.mkdir(root);
  const db = new DatabaseSync(path.join(root, "state_5.sqlite"));

  try {
    db.exec("CREATE TABLE threads(id TEXT,source TEXT,rollout_path TEXT)");

    for (const key of [id, other])
      db.prepare("INSERT INTO threads VALUES(?,?,?)").run(
        key,
        "vscode",
        path.join(root, "sessions", "rollout-" + key + ".jsonl"),
      );
    const file = path.join(root, "sessions", "rollout-" + id + ".jsonl");
    await fs.mkdir(path.dirname(file));

    const header = (originator: string) =>
      JSON.stringify({ type: "session_meta", payload: { id, originator } }) +
      "\n";

    await fs.writeFile(file, header("codex_cli_rs"));
    await expect(clean("codex")).resolves.toEqual({ preserved: 1 });
    expect(execute).not.toHaveBeenCalled();
    await fs.writeFile(file, header("omnyo"));
    execute.mockResolvedValueOnce({ stdout: "", stderr: "" });
    await expect(clean("codex")).rejects.toThrow("retained");
    execute.mockImplementationOnce(async () => {
      db.prepare("DELETE FROM threads WHERE id=?").run(id);
      await fs.unlink(file);

      return { stdout: "", stderr: "" };
    });
    await clean("codex");
    await clean("codex");
    expect(execute).toHaveBeenCalledWith(
      "codex",
      ["delete", "--force", id],
      expect.anything(),
    );
    expect(execute).toHaveBeenCalledTimes(2);
    expect(db.prepare("SELECT id FROM threads").all()).toEqual([{ id: other }]);
  } finally {
    db.close();
  }
});

async function codexPair(indexCompressed = false, archived = false) {
  const root = path.join(home, ".codex");
  const folder = path.join(root, archived ? "archived_sessions" : "sessions");
  await fs.mkdir(folder, { recursive: true });
  const plain = path.join(folder, "rollout-" + id + ".jsonl");
  const compressed = plain + ".zst";
  const sibling = path.join(folder, "rollout-" + other + ".jsonl.zst");
  const db = new DatabaseSync(path.join(root, "state_5.sqlite"));

  const header = (key: string, originator: string) =>
    zstdCompressSync(
      JSON.stringify({
        type: "session_meta",
        payload: { id: key, originator },
      }) + "\n",
    );

  const control = header(other, "codex_cli_rs");
  await fs.writeFile(sibling, control);
  db.exec(
    "CREATE TABLE threads(id TEXT PRIMARY KEY,source TEXT,rollout_path TEXT)",
  );
  const insert = db.prepare("INSERT INTO threads VALUES(?,?,?)");
  insert.run(id, "vscode", indexCompressed ? compressed : plain);
  insert.run(other, "cli", sibling);

  return { db, plain, compressed, sibling, header, control };
}

it.each([
  [false, false],
  [false, true],
  [true, false],
])(
  "checks the compressed Codex rollout before deletion (indexed compressed %s, archived %s)",
  async (indexCompressed, archived) => {
    const { db, compressed, header, sibling, control } = await codexPair(
      indexCompressed,
      archived,
    );

    try {
      await fs.writeFile(compressed, header(id, "omnyo"));
      execute.mockImplementationOnce(async () => {
        db.prepare("DELETE FROM threads WHERE id=?").run(id);
        await fs.unlink(compressed);

        return { stdout: "", stderr: "" };
      });
      await clean("codex");
      await clean("codex");
      expect(inspectDirectoryProcesses).toHaveBeenCalledWith(
        compressed,
        undefined,
        { allowFile: true, session: expect.any(Object) },
      );
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith(
        "codex",
        ["delete", "--force", id],
        expect.anything(),
      );
      expect(await fs.readFile(sibling)).toEqual(control);
      expect(db.prepare("SELECT id FROM threads").all()).toEqual([
        { id: other },
      ]);
    } finally {
      db.close();
    }
  },
);

it("refuses missing, foreign, ambiguous, busy or malformed compressed Codex rollouts", async () => {
  const { db, compressed, plain, header, sibling, control } = await codexPair();

  try {
    await fs.writeFile(compressed, header(id, "codex_cli_rs"));
    await expect(clean("codex")).resolves.toEqual({ preserved: 1 });
    await fs.writeFile(compressed, header(other, "omnyo"));
    await expect(clean("codex")).resolves.toEqual({ preserved: 1 });
    await fs.writeFile(compressed, "invalid zstd");
    await expect(clean("codex")).rejects.toThrow("origin");
    await fs.writeFile(compressed, header(id, "omnyo"));
    await fs.writeFile(plain, "");
    await expect(clean("codex")).rejects.toThrow("Ambiguous");
    await fs.unlink(plain);
    vi.mocked(inspectDirectoryProcesses).mockResolvedValueOnce({
      kind: "busy",
      message: "busy",
    });
    await expect(clean("codex")).rejects.toThrow("in use");
    await fs.unlink(compressed);
    await expect(clean("codex")).rejects.toThrow("Missing Codex rollout");
    await fs.symlink(sibling, compressed);
    await expect(clean("codex")).rejects.toThrow("Unsafe");
    expect(execute).not.toHaveBeenCalled();
    expect(await fs.readFile(sibling)).toEqual(control);
  } finally {
    db.close();
  }
});

it("leaves a Codex session with a native CLI index alone", async () => {
  const { db, compressed, header } = await codexPair(true);

  try {
    await fs.writeFile(compressed, header(id, "omnyo"));
    db.prepare("UPDATE threads SET source='cli' WHERE id=?").run(id);
    await expect(clean("codex")).resolves.toEqual({ preserved: 1 });
    expect(execute).not.toHaveBeenCalled();
    expect((await fs.stat(compressed)).isFile()).toBe(true);
  } finally {
    db.close();
  }
});

it("rejects a compressed rollout replaced during the idle check", async () => {
  const { db, compressed, header } = await codexPair();

  try {
    await fs.writeFile(compressed, header(id, "omnyo"));
    vi.mocked(inspectDirectoryProcesses).mockImplementationOnce(async () => {
      await fs.rename(compressed, compressed + ".old");
      await fs.writeFile(compressed, header(id, "codex_cli_rs"));

      return { kind: "idle" as const };
    });
    await expect(clean("codex")).rejects.toThrow("changed");
    expect(execute).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

it("detects an indexed deletion that leaves a compressed rollout behind", async () => {
  const { db, compressed, header } = await codexPair();

  try {
    await fs.writeFile(compressed, header(id, "bb"));
    execute.mockImplementationOnce(async () => {
      db.prepare("DELETE FROM threads WHERE id=?").run(id);

      return { stdout: "", stderr: "" };
    });
    await expect(clean("codex")).rejects.toThrow("retained");
    expect((await fs.stat(compressed)).isFile()).toBe(true);
  } finally {
    db.close();
  }
});

it.each([false, true])(
  "preserves mixed Codex history even after an owned first record (compressed %s)",
  async (compressedIndex) => {
    const { db, compressed, plain } = await codexPair(compressedIndex);
    const file = compressedIndex ? compressed : plain;

    const meta = (originator: string, key = id, source = "vscode") =>
      JSON.stringify({
        type: "session_meta",
        payload: { id: key, originator, source },
      });

    const first =
      meta("omnyo") +
      "\n" +
      JSON.stringify({
        type: "event_msg",
        payload: { type: "task_complete" },
      }) +
      "\n";

    const write = (value: string) =>
      fs.writeFile(file, compressedIndex ? zstdCompressSync(value) : value);

    try {
      for (const tail of [
        meta("codex_cli_rs"),
        meta("omnyo", other),
        meta("omnyo", id, "cli"),
        JSON.stringify({ type: "session_meta" }),
      ]) {
        const history = first + tail + "\n";
        await write(history);
        await expect(clean("codex")).resolves.toEqual({ preserved: 1 });
        expect(await fs.readFile(file)).toEqual(
          compressedIndex ? zstdCompressSync(history) : Buffer.from(history),
        );
      }

      await write(first + "{");
      await expect(clean("codex")).rejects.toThrow("origin");

      if (compressedIndex) {
        await fs.writeFile(
          compressed,
          zstdCompressSync(first + meta("bb")).subarray(0, -2),
        );
        await expect(clean("codex")).rejects.toThrow("origin");
      }

      expect(execute).not.toHaveBeenCalled();
      await write(first + "\n" + meta("bb"));
      execute.mockImplementationOnce(async () => {
        db.prepare("DELETE FROM threads WHERE id=?").run(id);
        await fs.unlink(file);

        return { stdout: "", stderr: "" };
      });
      await expect(clean("codex")).resolves.toEqual({ preserved: 0 });
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  },
);

it("holds Claude companions without a primary transcript and retries safely", async () => {
  const base = await transcript(id);
  const claudeRoot = path.join(home, ".claude");
  const sidecar = path.join(claudeRoot, "file-history", id);
  const orphanedSubagent = path.join(base, "subagents", "agent-1.jsonl");
  await fs.mkdir(sidecar, { recursive: true });
  await fs.writeFile(orphanedSubagent, "preserve");
  await fs.unlink(base + ".jsonl");

  await expect(clean("claude-code")).rejects.toThrow("matching transcript");
  await expect(fs.readFile(orphanedSubagent, "utf8")).resolves.toBe("preserve");
  await expect(fs.stat(sidecar)).resolves.toBeDefined();
  expect(execute).not.toHaveBeenCalled();

  await transcript(id);
  await expect(clean("claude-code")).resolves.toEqual({ preserved: 0 });
  await expect(fs.stat(base)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(sidecar)).rejects.toMatchObject({ code: "ENOENT" });
});

it("recognizes Claude companion-only residue even without a projects directory", async () => {
  const base = path.join(home, ".claude", "tasks", id);
  await fs.mkdir(base, { recursive: true });

  await expect(clean("claude-code")).rejects.toThrow("matching transcript");
  await expect(fs.stat(base)).resolves.toBeDefined();
});

it("does not use a transcript from another project to remove Claude companions", async () => {
  const base = await transcript(id);
  const otherProject = path.join(path.dirname(path.dirname(base)), "other", id);
  await fs.mkdir(otherProject, { recursive: true });

  await expect(clean("claude-code")).rejects.toThrow("matching transcript");
  await expect(fs.stat(otherProject)).resolves.toBeDefined();
  await expect(fs.stat(base + ".jsonl")).resolves.toBeDefined();
});

function projection(root: string) {
  const db = new DatabaseSync(path.join(root, "thread_history_1.sqlite"));
  db.exec(
    "CREATE TABLE thread_items(thread_id TEXT PRIMARY KEY, item_json TEXT)",
  );
  const insert = db.prepare("INSERT INTO thread_items VALUES(?, ?)");
  insert.run(id, "owned");
  insert.run(other, "keep");

  return db;
}

function paginatedIndex(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE threads ADD COLUMN originator TEXT;
    ALTER TABLE threads ADD COLUMN history_mode TEXT;
    ALTER TABLE threads ADD COLUMN archived INTEGER;
    ALTER TABLE threads ADD COLUMN is_pinned INTEGER;
    ALTER TABLE threads ADD COLUMN updated_at_ms INTEGER;
  `);
  db.prepare(
    "UPDATE threads SET originator='omnyo', history_mode='paginated', archived=1, is_pinned=0, updated_at_ms=1 WHERE id=?",
  ).run(id);
}

it.each([true, false])(
  "clears an archived paginated Omnyo session without a rollout (projection %s)",
  async (projected) => {
    const { db, plain, sibling, control } = await codexPair(false, true);
    const history = projection(path.dirname(path.dirname(plain)));

    try {
      paginatedIndex(db);

      if (!projected)
        history.prepare("DELETE FROM thread_items WHERE thread_id=?").run(id);
      execute.mockImplementationOnce(async () => {
        db.prepare("DELETE FROM threads WHERE id=?").run(id);
        history.prepare("DELETE FROM thread_items WHERE thread_id=?").run(id);

        return { stdout: "", stderr: "" };
      });
      await expect(clean("codex")).resolves.toEqual({ preserved: 0 });
      await expect(clean("codex")).resolves.toEqual({ preserved: 0 });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith(
        "codex",
        ["delete", "--force", id],
        expect.anything(),
      );
      expect(await fs.readFile(sibling)).toEqual(control);
      expect(
        history.prepare("SELECT thread_id FROM thread_items").all(),
      ).toEqual([{ thread_id: other }]);
    } finally {
      history.close();
      db.close();
    }
  },
);

it.each([
  "foreign",
  "pinned",
  "unarchived",
  "legacy",
  "alternate",
  "history",
  "changed",
] as const)(
  "does not delete an unverified paginated session (%s)",
  async (kind) => {
    const { db, plain, header } = await codexPair(false, true);
    const root = path.dirname(path.dirname(plain));

    try {
      paginatedIndex(db);

      if (kind === "foreign")
        db.prepare("UPDATE threads SET originator='codex-tui' WHERE id=?").run(
          id,
        );

      if (kind === "pinned")
        db.prepare("UPDATE threads SET is_pinned=1 WHERE id=?").run(id);

      if (kind === "unarchived")
        db.prepare("UPDATE threads SET archived=0 WHERE id=?").run(id);

      if (kind === "legacy")
        db.prepare("UPDATE threads SET history_mode=NULL WHERE id=?").run(id);

      if (kind === "alternate") {
        await fs.mkdir(path.join(root, "sessions"));
        await fs.writeFile(
          path.join(root, "sessions", "rollout-copy-" + id + ".jsonl.zst"),
          header(id, "codex_cli_rs"),
        );
      }

      if (kind === "history")
        await fs.writeFile(
          path.join(root, "history.jsonl"),
          JSON.stringify({ session_id: id }) + "\n",
        );

      if (kind === "changed") {
        const open = fs.opendir;
        vi.spyOn(fs, "opendir").mockImplementationOnce(async (dir) => {
          db.prepare("UPDATE threads SET updated_at_ms=2 WHERE id=?").run(id);

          return open(dir);
        });
      }

      await expect(clean("codex")).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
      expect(
        db.prepare("SELECT id FROM threads WHERE id=?").get(id),
      ).toMatchObject({ id });
    } finally {
      vi.restoreAllMocks();
      db.close();
    }
  },
);

it("holds a missing indexed Codex rollout with surviving projected history", async () => {
  const { db, plain } = await codexPair();
  const history = projection(path.dirname(path.dirname(plain)));

  try {
    await expect(clean("codex")).rejects.toThrow("retained history projection");
    expect(execute).not.toHaveBeenCalled();
    expect(
      history.prepare("SELECT COUNT(*) AS count FROM thread_items").get(),
    ).toMatchObject({ count: 2 });
    expect(
      db.prepare("SELECT id FROM threads WHERE id = ?").get(id),
    ).toMatchObject({ id });
  } finally {
    history.close();
    db.close();
  }
});

it("requires Codex to clear its projection before acknowledging native deletion", async () => {
  const { db, plain, compressed, header } = await codexPair();
  const history = projection(path.dirname(path.dirname(plain)));

  try {
    await fs.writeFile(compressed, header(id, "omnyo"));
    execute.mockImplementationOnce(async () => {
      db.prepare("DELETE FROM threads WHERE id = ?").run(id);
      await fs.unlink(compressed);

      return { stdout: "", stderr: "" };
    });

    await expect(clean("codex")).rejects.toThrow("history projection");
    await expect(clean("codex")).rejects.toThrow("history projection");
    expect(execute).toHaveBeenCalledTimes(1);

    history.prepare("DELETE FROM thread_items WHERE thread_id = ?").run(id);
    await expect(clean("codex")).resolves.toEqual({ preserved: 0 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(
      history.prepare("SELECT thread_id, item_json FROM thread_items").all(),
    ).toEqual([{ thread_id: other, item_json: "keep" }]);
  } finally {
    history.close();
    db.close();
  }
});

it("does not interpret a relative Codex home against the worker's directory", async () => {
  await expect(
    removeNativeSessions(
      { providerId: "codex", sessionIds: [id] },
      home,
      home,
      { ...env, CODEX_HOME: "relative" },
    ),
  ).rejects.toThrow("relative Codex home");
  expect(execute).not.toHaveBeenCalled();
});

it("uses the same custom Codex home for exact verification and its CLI operation", async () => {
  const root = path.join(home, "custom-root");
  const folder = path.join(root, "sessions");
  const rollout = path.join(folder, "rollout-" + id + ".jsonl");

  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    rollout,
    JSON.stringify({
      type: "session_meta",
      payload: { id, originator: "omnyo" },
    }) + "\n",
  );
  const db = new DatabaseSync(path.join(root, "state_5.sqlite"));

  try {
    db.exec(
      "CREATE TABLE threads(id TEXT PRIMARY KEY, source TEXT, rollout_path TEXT)",
    );
    db.prepare("INSERT INTO threads VALUES(?, 'vscode', ?)").run(id, rollout);
    execute.mockImplementationOnce(async () => {
      await fs.unlink(rollout);
      db.prepare("DELETE FROM threads WHERE id = ?").run(id);

      return { stdout: "", stderr: "" };
    });

    await expect(
      removeNativeSessions(
        { providerId: "codex", sessionIds: [id] },
        home,
        home,
        { ...env, CODEX_HOME: " " + root + " " },
      ),
    ).resolves.toEqual({ preserved: 0 });
    expect(execute).toHaveBeenCalledWith(
      "codex",
      ["delete", "--force", id],
      expect.objectContaining({ env: { ...env, CODEX_HOME: root } }),
    );
  } finally {
    db.close();
  }
});

it.each(["rollout", "session index", "prompt history"] as const)(
  "holds residual Codex %s when there is no state index row",
  async (kind) => {
    const { db, plain, header } = await codexPair();
    const root = path.dirname(path.dirname(plain));

    try {
      db.prepare("DELETE FROM threads WHERE id = ?").run(id);

      const file =
        kind === "rollout"
          ? path.join(
              root,
              "archived_sessions",
              "rollout-2026-01-01-" + id + ".jsonl.zst",
            )
          : path.join(
              root,
              kind === "session index"
                ? "session_index.jsonl"
                : "history.jsonl",
            );

      await fs.mkdir(path.dirname(file), { recursive: true });

      const contents =
        kind === "rollout"
          ? header(id, "omnyo")
          : JSON.stringify({
              [kind === "session index" ? "id" : "session_id"]: id,
            }) + "\n";

      await fs.writeFile(file, contents);

      await expect(clean("codex")).rejects.toThrow(
        "retained session files or history",
      );
      expect(execute).not.toHaveBeenCalled();
      await expect(fs.readFile(file)).resolves.toEqual(Buffer.from(contents));
    } finally {
      db.close();
    }
  },
);

it("serializes concurrent Codex deletions for the same CODEX_HOME and sanitizes CLI failure details", async () => {
  const root = path.join(home, ".codex");
  const folder = path.join(root, "sessions");
  await fs.mkdir(folder, { recursive: true });
  const db = new DatabaseSync(path.join(root, "state_5.sqlite"));

  const header = (key: string) =>
    JSON.stringify({
      type: "session_meta",
      payload: { id: key, originator: "omnyo" },
    }) + "\n";

  const order: string[] = [];

  try {
    db.exec(
      "CREATE TABLE threads(id TEXT PRIMARY KEY, source TEXT, rollout_path TEXT)",
    );

    for (const key of [id, other]) {
      const file = path.join(folder, "rollout-" + key + ".jsonl");
      await fs.writeFile(file, header(key));
      db.prepare("INSERT INTO threads VALUES(?, 'vscode', ?)").run(key, file);
    }

    execute.mockImplementation(async (_cmd, args) => {
      const target = args[2]!;
      order.push(`start:${target}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
      order.push(`end:${target}`);
      db.prepare("DELETE FROM threads WHERE id = ?").run(target);
      await fs.unlink(path.join(folder, "rollout-" + target + ".jsonl"));

      return { stdout: "", stderr: "" };
    });

    await Promise.all([clean("codex", id), clean("codex", other)]);
    expect(order).toEqual([
      `start:${id}`,
      `end:${id}`,
      `start:${other}`,
      `end:${other}`,
    ]);

    const secret = "sk-ant-do-not-leak-secret";
    const third = randomUUID();
    const thirdFile = path.join(folder, "rollout-" + third + ".jsonl");
    await fs.writeFile(thirdFile, header(third));
    db.prepare("INSERT INTO threads VALUES(?, 'vscode', ?)").run(
      third,
      thirdFile,
    );
    execute.mockRejectedValueOnce(
      Object.assign(new Error(`failed: ${secret}`), {
        code: 1,
        signal: "SIGTERM",
        killed: true,
        stderr: secret,
      }),
    );

    let thrown: unknown;

    try {
      await clean("codex", third);
    } catch (error) {
      thrown = error;
    }

    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain(
      "Codex native session cleanup failed (code=1, signal=SIGTERM, killed=true)",
    );
    expect(message).not.toContain(secret);
  } finally {
    db.close();
  }
});
