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
      expect(inspectDirectoryProcesses).toHaveBeenCalledWith(compressed);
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
