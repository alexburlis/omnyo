import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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

function clean(
  providerId: "codex" | "claude-code" | "acp-antigravity",
  sessionId: string = id,
) {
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
  await expect(clean("claude-code")).rejects.toThrow("ownership");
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
    await expect(clean("codex")).rejects.toThrow("origin");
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

it("rejects a broad Antigravity preview and verifies exact removal", async () => {
  const root = path.join(home, ".gemini", "antigravity-cli", "conversations");
  await fs.mkdir(root, { recursive: true });
  const file = path.join(root, id + ".db");
  await fs.writeFile(file, "");
  execute.mockResolvedValueOnce({ stdout: id + " " + other, stderr: "" });
  await expect(clean("acp-antigravity")).rejects.toThrow("exactly one");
  expect(execute).toHaveBeenCalledTimes(1);
  execute
    .mockResolvedValueOnce({ stdout: id, stderr: "" })
    .mockImplementationOnce(async () => {
      await fs.unlink(file);

      return { stdout: "", stderr: "" };
    });
  await clean("acp-antigravity");
  expect(execute).toHaveBeenLastCalledWith(
    "agy",
    ["conversations", "clean", "--yes", id],
    expect.anything(),
  );
});
