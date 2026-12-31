import { sessionHash } from "./exclusions.js";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExperimentalHostWatchListener } from "@omnyo/plugin-sdk";
import {
  experimental_createHostEntryHarness,
  type ExperimentalCreateHostEntryHarnessOptions,
} from "@omnyo/plugin-sdk/testing/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HISTORY_LIMITS, readChatOutputSchema } from "./host-contract.js";
import { createChatImporterHostEntry } from "./host.js";
import { LIVE_WATCH_IDLE_MS } from "./live-watch.js";
import {
  claudeAssistant,
  claudeSessionPath,
  claudeSlug,
  claudeUser,
  codexAgentMessage,
  codexMeta,
  codexRolloutPath,
  codexTaskComplete,
  codexTaskStarted,
  codexUserMessage,
  createFixtureHome,
  fingerprintTree,
  HOUR_MS,
  NOW_MS,
  writeJsonl,
  writeSimpleCodexChat,
  type FixtureHome,
  type JsonLine,
} from "./native/testing/fixture-store.js";

let home: FixtureHome;

beforeEach(async () => {
  home = await createFixtureHome();
});

afterEach(async () => {
  await home.cleanup();
});

const RECENT = NOW_MS - 2 * HOUR_MS;

function harness(
  env: Readonly<Record<string, string>> = {},
  options?: ExperimentalCreateHostEntryHarnessOptions,
) {
  return experimental_createHostEntryHarness(
    createChatImporterHostEntry({
      homeDir: home.homeDir,
      env,
      platform: "darwin",
    }),
    options,
  );
}

async function makeWorktree(): Promise<{
  repository: string;
  worktree: string;
}> {
  const repository = path.join(home.homeDir, "projects", "app");
  const adminDir = path.join(repository, ".git", "worktrees", "feature");
  const worktree = path.join(home.homeDir, "worktrees", "app", "feature");

  await fs.mkdir(adminDir, { recursive: true });
  await fs.writeFile(path.join(adminDir, "commondir"), "../..\n");
  await fs.mkdir(worktree, { recursive: true });
  await fs.writeFile(path.join(worktree, ".git"), `gitdir: ${adminDir}\n`);

  return { repository, worktree };
}

describe("chat importer host entry", () => {
  it("previews one old rollout without listing sessions, reading the title index or changing the store", async () => {
    const { repository, worktree } = await makeWorktree();
    const old = NOW_MS - 400 * 24 * HOUR_MS;

    const codexFile = await writeSimpleCodexChat(home.codexHome, {
      id: "old",
      cwd: worktree,
      startAt: old,
      lastAt: old + 3000,
      prompt: "Recovered",
    });

    const index = path.join(home.codexHome, "session_index.jsonl");
    await writeJsonl(index, [{ id: "old", thread_name: "Indexed" }], RECENT);
    const before = await fingerprintTree(home.homeDir);
    const readdir = vi.spyOn(fs, "readdir");
    const lstat = vi.spyOn(fs, "lstat");

    try {
      const result = await harness().experimental_call("scan", {
        codexFile,
        exclusions: [],
        resolvePaths: [home.workDir],
      });

      expect(result.chats).toMatchObject([
        { sourceProviderThreadId: "old", sourcePath: codexFile },
      ]);
      expect(result.resolvedPaths).toEqual([
        { path: home.workDir, realPath: home.workDir },
        { path: repository, realPath: repository },
      ]);
      expect(readdir).not.toHaveBeenCalled();
      expect(lstat).not.toHaveBeenCalledWith(index);
    } finally {
      readdir.mockRestore();
      lstat.mockRestore();
    }

    expect(await fingerprintTree(home.homeDir)).toEqual(before);
  });

  it("rejects paths outside the native store, links, excluded IDs and mismatched files", async () => {
    const host = harness();

    const file = await writeSimpleCodexChat(home.codexHome, {
      id: "one",
      cwd: home.workDir,
      startAt: RECENT,
      lastAt: RECENT + 3000,
      prompt: "Private",
    });

    const outside = path.join(home.homeDir, path.basename(file));
    const alias = path.join(home.codexHome, "sessions", path.basename(file));
    const wrong = codexRolloutPath(home.codexHome, RECENT, "wrong");
    await fs.copyFile(file, outside);
    await fs.copyFile(file, wrong);
    await fs.symlink(file, alias);

    const scan = (codexFile: string, exclusions: string[] = []) =>
      host.experimental_call("scan", {
        codexFile,
        exclusions,
        resolvePaths: [],
      });

    for (const candidate of [outside, alias, wrong, path.basename(file)]) {
      await expect(scan(candidate)).rejects.toThrow();
    }

    await expect(scan(file, [sessionHash("codex", "one")])).rejects.toThrow();
    await fs.link(file, path.join(home.homeDir, "copy"));
    await expect(scan(file)).rejects.toThrow();
  });

  it("hides case variants of a protected UUID on a newly enrolled host", async () => {
    const id = "74fc589c-4043-4f82-ac53-dd879e984da7";

    const file = await writeSimpleCodexChat(home.codexHome, {
      id,
      cwd: home.homeDir,
      startAt: RECENT,
      lastAt: RECENT,
      prompt: "Private launch",
    });

    const exclusions = [sessionHash("codex", id.toUpperCase())];
    expect(exclusions).toEqual([sessionHash("codex", id)]);

    for (const host of [harness(), harness()]) {
      const scan = await host.experimental_call("scan", {
        days: 2,
        nowMs: NOW_MS,
        resolvePaths: [],
        exclusions,
      });

      expect(scan.chats).toEqual([]);
      expect(scan.dropped).toEqual([]);
      await expect(
        host.experimental_call("readChat", {
          providerId: "codex",
          sourcePath: file,
          sourceProviderThreadId: id,
          exclusions,
        }),
      ).rejects.toThrow();
    }
  });
  it("excludes the reserved home before identity on every host restart", async () => {
    const root = path.join(home.homeDir, ".omnyo-protected", "run", "home");
    const id = "no-identity";

    const file = await writeSimpleCodexChat(root, {
      id,
      cwd: home.homeDir,
      startAt: RECENT,
      lastAt: RECENT,
      prompt: "Private launch",
    });

    for (const host of [
      harness({ CODEX_HOME: root }),
      harness({ CODEX_HOME: root }),
    ]) {
      const scan = await host.experimental_call("scan", {
        exclusions: [],
        days: 2,
        nowMs: NOW_MS,
        resolvePaths: [],
      });

      expect(scan.roots.codex).toBeNull();
      expect(scan.chats).toEqual([]);
      expect(scan.dropped).toEqual([]);
      await expect(
        host.experimental_call("readChat", {
          exclusions: [],
          providerId: "codex",
          sourcePath: file,
          sourceProviderThreadId: id,
        }),
      ).rejects.toThrow();
    }
  });

  it("never traverses protected directories in otherwise ordinary stores", async () => {
    const root = path.join(home.codexHome, "sessions", ".omnyo-protected");
    const claude = path.join(home.claudeDir, "projects", ".omnyo-protected");
    await Promise.all([
      fs.mkdir(root, { recursive: true }),
      fs.mkdir(claude, { recursive: true }),
    ]);
    const readdir = vi.spyOn(fs, "readdir");

    try {
      const scan = await harness().experimental_call("scan", {
        exclusions: [],
        days: 2,
        nowMs: NOW_MS,
        resolvePaths: [],
      });

      expect(scan.chats).toEqual([]);
      expect(scan.dropped).toEqual([]);
      expect(readdir.mock.calls.flatMap(([p]) => String(p))).not.toContain(
        root,
      );
      expect(readdir.mock.calls.flatMap(([p]) => String(p))).not.toContain(
        claude,
      );
    } finally {
      readdir.mockRestore();
    }
  });

  it("scans both stores through the host contract and leaves every native file unchanged", async () => {
    const { repository, worktree } = await makeWorktree();

    await writeSimpleCodexChat(home.codexHome, {
      id: "codex-chat",
      cwd: worktree,
      startAt: RECENT - HOUR_MS,
      lastAt: RECENT,
      prompt: "Ship the relay fix",
    });
    await writeJsonl(
      path.join(home.codexHome, "session_index.jsonl"),
      [{ id: "codex-chat", thread_name: "Relay fix", updated_at: "x" }],
      RECENT,
    );
    const claudeLine = { sessionId: "claude-chat", cwd: repository };

    await writeJsonl(
      claudeSessionPath(home.claudeDir, claudeSlug(repository), "claude-chat"),
      [
        claudeUser(claudeLine, RECENT - 30_000, "Review the sidebar"),
        claudeAssistant(claudeLine, RECENT - 10_000, "m1", {
          type: "text",
          text: "Reviewed.",
        }),
      ],
      RECENT,
    );
    await writeSimpleCodexChat(home.codexHome, {
      id: "omnyo-chat",
      cwd: repository,
      startAt: RECENT,
      lastAt: RECENT,
      prompt: "managed",
      meta: { originator: "omnyo", threadSource: null },
    });
    const before = await fingerprintTree(home.homeDir);
    const host = harness();

    const scan = await host.experimental_call("scan", {
      exclusions: [],
      days: 2,
      nowMs: NOW_MS,
      resolvePaths: [],
    });

    const exclusions = [
      sessionHash("codex", "codex-chat"),
      sessionHash("codex", "omnyo-chat"),
    ];

    const visible = await host.experimental_call("scan", {
      exclusions,
      days: 2,
      nowMs: NOW_MS,
      resolvePaths: [],
    });

    expect(visible.chats.map((c) => c.sourceProviderThreadId)).toEqual([
      "claude-chat",
    ]);
    expect(visible.dropped).toEqual([]);
    await expect(
      host.experimental_call("readChat", {
        exclusions,
        providerId: "codex",
        sourcePath: scan.chats[0]!.sourcePath,
        sourceProviderThreadId: "codex-chat",
      }),
    ).rejects.toThrow();
    expect(scan.homeDir).toBe(home.homeDir);
    expect(scan.roots).toEqual({
      codex: home.codexHome,
      claude: home.claudeDir,
    });
    expect(scan.chats.map((chat) => chat.sourceProviderThreadId)).toEqual([
      "codex-chat",
      "claude-chat",
    ]);
    expect(scan.chats[0]).toMatchObject({
      title: "Relay fix",
      firstPrompt: "Ship the relay fix",
      client: "cli",
      projectRoot: {
        path: worktree,
        kind: "git-worktree",
        mainRepositoryPath: repository,
      },
    });
    expect(scan.chats[1]).toMatchObject({
      projectRoot: { path: repository, kind: "git", mainRepositoryPath: null },
    });
    expect(scan.dropped).toEqual([
      { providerId: "codex", reason: "omnyo-session", count: 1 },
    ]);

    for (const chat of scan.chats) {
      const read = await host.experimental_call("readChat", {
        exclusions: [],
        providerId: chat.providerId,
        sourcePath: chat.sourcePath,
        sourceProviderThreadId: chat.sourceProviderThreadId,
      });

      expect(read.summary).toEqual(chat);
      expect(read.turns).toHaveLength(1);
    }

    expect(await fingerprintTree(home.homeDir)).toEqual(before);
    await host.experimental_dispose();
  });

  it("resolves stores from CODEX_HOME and CLAUDE_CONFIG_DIR", async () => {
    const codexHome = path.join(home.homeDir, "alt", "codex");

    await writeSimpleCodexChat(codexHome, {
      id: "alt",
      cwd: home.workDir,
      startAt: RECENT,
      lastAt: RECENT,
      prompt: "hello",
    });
    await writeSimpleCodexChat(home.codexHome, {
      id: "default-home",
      cwd: home.workDir,
      startAt: RECENT,
      lastAt: RECENT,
      prompt: "hidden",
    });

    const host = harness({
      CODEX_HOME: "~/alt/codex",
      CLAUDE_CONFIG_DIR: "missing",
    });

    const scan = await host.experimental_call("scan", {
      exclusions: [],
      days: 1,
      nowMs: NOW_MS,
      resolvePaths: [],
    });

    expect(scan.roots).toEqual({ codex: codexHome, claude: null });
    expect(scan.chats.map((chat) => chat.sourceProviderThreadId)).toEqual([
      "alt",
    ]);
    await host.experimental_dispose();
  });

  it("rejects a day window outside 1 to 365", async () => {
    const host = harness();

    await expect(
      host.experimental_call("scan", {
        exclusions: [],
        days: 0,
        nowMs: NOW_MS,
        resolvePaths: [],
      }),
    ).rejects.toThrow();
    await expect(
      host.experimental_call("scan", {
        exclusions: [],
        days: 366,
        nowMs: NOW_MS,
        resolvePaths: [],
      }),
    ).rejects.toThrow();
    await host.experimental_dispose();
  });

  it("resolves requested project paths in request order, with null for paths that do not resolve", async () => {
    const linked = path.join(home.homeDir, "linked-app");
    const missing = path.join(home.homeDir, "gone", "app");

    await fs.symlink(home.workDir, linked, "dir");
    const host = harness();

    const scan = await host.experimental_call("scan", {
      exclusions: [],
      days: 1,
      nowMs: NOW_MS,
      resolvePaths: [linked, missing, home.workDir, "relative/app", linked],
    });

    expect(scan.resolvedPaths).toEqual([
      { path: linked, realPath: home.workDir },
      { path: missing, realPath: null },
      { path: home.workDir, realPath: home.workDir },
      { path: "relative/app", realPath: null },
      { path: linked, realPath: home.workDir },
    ]);
    await expect(
      host.experimental_call("scan", {
        exclusions: [],
        days: 1,
        nowMs: NOW_MS,
        resolvePaths: Array.from({ length: 1001 }, () => home.workDir),
      }),
    ).rejects.toThrow();
    await host.experimental_dispose();
  });

  it("drops the oldest turns when the chat exceeds the serialized budget", async () => {
    const id = "long-chat";
    const turnCount = 90;

    const lines: JsonLine[] = [
      codexMeta({ id, cwd: home.workDir, at: RECENT }),
    ];

    for (let index = 0; index < turnCount; index += 1) {
      const at = RECENT + index * 1000;

      lines.push(
        codexTaskStarted(at, `t${index}`),
        codexUserMessage(at, `u${index}`, `Question ${index}`),
        codexAgentMessage(
          at + 1,
          `a${index}`,
          `${index} `.padEnd(HISTORY_LIMITS.agentTextChars + 500, "w"),
        ),
        codexTaskComplete(at + 2, `t${index}`),
      );
    }

    const sourcePath = await writeJsonl(
      codexRolloutPath(home.codexHome, RECENT, id),
      lines,
      RECENT + turnCount * 1000,
    );

    const host = harness();

    const read = await host.experimental_call("readChat", {
      exclusions: [],
      providerId: "codex",
      sourcePath,
      sourceProviderThreadId: id,
    });

    expect(read.totalTurns).toBe(turnCount);
    expect(read.omittedTurns).toBeGreaterThan(0);
    expect(read.turns).toHaveLength(turnCount - read.omittedTurns);
    expect(read.turns.at(-1)?.userText).toBe(`Question ${turnCount - 1}`);
    expect(read.turns[0]?.userText).toBe(`Question ${read.omittedTurns}`);
    expect(Buffer.byteLength(JSON.stringify(read))).toBeLessThanOrEqual(
      HISTORY_LIMITS.serializedChatBytes,
    );
    expect(read.turns[0]?.items[0]).toMatchObject({ type: "agentMessage" });
    const firstItem = read.turns[0]?.items[0];

    expect(
      firstItem?.type === "agentMessage" ? firstItem.text.length : 0,
    ).toBeLessThanOrEqual(HISTORY_LIMITS.agentTextChars);
    expect(readChatOutputSchema.safeParse(read).success).toBe(true);
    await host.experimental_dispose();
  });
});

const LIVE_RECENT = NOW_MS - HOUR_MS / 2;

function watchHarness() {
  const listeners = new Map<string, ExperimentalHostWatchListener>();
  const dispose = vi.fn<(rootPath: string) => void>();

  const watch = vi.fn<
    NonNullable<ExperimentalCreateHostEntryHarnessOptions["experimental_watch"]>
  >(({ rootPath }, listener) => {
    listeners.set(rootPath, listener);

    return {
      dispose: async () => {
        listeners.delete(rootPath);
        dispose(rootPath);
      },
    };
  });

  const host = harness({}, { experimental_watch: watch });

  return { host, listeners, watch, dispose };
}

function liveCodex(
  id: string,
  lastAt = LIVE_RECENT,
  meta?: Parameters<typeof writeSimpleCodexChat>[1]["meta"],
) {
  return writeSimpleCodexChat(home.codexHome, {
    id,
    cwd: home.workDir,
    startAt: LIVE_RECENT,
    lastAt,
    prompt: "Check recent CLI work",
    meta,
  });
}

function liveScanInput(exclusions: string[] = []) {
  return { days: 1 as const, nowMs: NOW_MS, exclusions, resolvePaths: [] };
}

describe("live CLI discovery", () => {
  it("returns only recent interactive CLI chats from the enrolled stores", async () => {
    const root = path.join(home.codexHome, "sessions");
    const claudeRoot = path.join(home.claudeDir, "projects");
    const { host, watch } = watchHarness();

    try {
      await Promise.all([
        liveCodex("live"),
        liveCodex("ide", LIVE_RECENT, { originator: "codex_vscode" }),
        liveCodex("scripted", LIVE_RECENT, { originator: "script" }),
        liveCodex("managed", LIVE_RECENT, { originator: "omnyo" }),
        liveCodex("adopted-fork", LIVE_RECENT, { forkedFromId: "adopted" }),
        writeSimpleCodexChat(home.codexHome, {
          id: "old",
          cwd: home.workDir,
          startAt: RECENT,
          lastAt: RECENT,
          prompt: "Old",
        }),
        writeJsonl(
          claudeSessionPath(
            home.claudeDir,
            claudeSlug(home.workDir),
            "claude-live",
          ),
          [
            claudeUser(
              { sessionId: "claude-live", cwd: home.workDir },
              LIVE_RECENT,
              "Recent prompt",
            ),
          ],
          LIVE_RECENT,
        ),
        writeJsonl(
          claudeSessionPath(
            home.claudeDir,
            claudeSlug(home.workDir),
            "claude-desktop",
          ),
          [
            claudeUser(
              {
                sessionId: "claude-desktop",
                cwd: home.workDir,
                entrypoint: "claude-desktop",
              },
              LIVE_RECENT,
              "Desktop prompt",
            ),
          ],
          LIVE_RECENT,
        ),
      ]);

      const scan = await host.experimental_call(
        "liveScan",
        liveScanInput([sessionHash("codex", "adopted")]),
      );

      expect(
        new Set(scan.chats.map((chat) => chat.sourceProviderThreadId)),
      ).toEqual(new Set(["live", "claude-live"]));
      expect(
        watch.mock.calls.map(([options]) => options.rootPath).sort(),
      ).toEqual([root, claudeRoot].sort());
      expect(scan.dropped).toEqual([
        { providerId: "codex", reason: "omnyo-session", count: 1 },
        { providerId: "codex", reason: "scripted-session", count: 1 },
      ]);
    } finally {
      await host.experimental_dispose();
    }
  });

  it("reconciles file updates and deletes without traversing unrelated history", async () => {
    const first = await liveCodex("first");
    const untouched = await liveCodex("untouched");
    const root = path.join(home.codexHome, "sessions");
    const { host, listeners, watch } = watchHarness();
    const readdir = vi.spyOn(fs, "readdir");
    const realpath = vi.spyOn(fs, "realpath");

    try {
      await host.experimental_call("liveScan", liveScanInput());
      await liveCodex("first", LIVE_RECENT + 1000);
      const created = await liveCodex("created");
      await listeners.get(root)!({
        kind: "changed",
        changes: [{ path: first, type: "update" }],
      });
      await listeners.get(root)!({
        kind: "changed",
        changes: [{ path: created, type: "create" }],
      });
      expect(host.experimental_getSignals()).toEqual([
        { signal: "changed", payload: null },
      ]);
      readdir.mockClear();
      realpath.mockClear();

      const updated = await host.experimental_call("liveScan", liveScanInput());
      expect(updated.chats[0]).toMatchObject({
        sourcePath: first,
        lastMessageAt: LIVE_RECENT + 1000,
      });
      expect(updated.chats.map((chat) => chat.sourcePath)).toContain(created);
      expect(readdir).not.toHaveBeenCalled();
      expect(realpath.mock.calls.map(([file]) => file)).not.toContain(
        untouched,
      );
      expect(watch).toHaveBeenCalledTimes(1);

      await fs.unlink(first);
      await listeners.get(root)!({
        kind: "changed",
        changes: [{ path: first, type: "delete" }],
      });

      const denied = await host.experimental_call(
        "liveScan",
        liveScanInput([sessionHash("codex", "created")]),
      );

      expect(denied.chats.map((chat) => chat.sourcePath)).toEqual([untouched]);
      expect(host.experimental_getSignals()).toHaveLength(2);
    } finally {
      readdir.mockRestore();
      realpath.mockRestore();
      await host.experimental_dispose();
    }
  });

  it("ignores out-of-store, protected and adopted watcher paths", async () => {
    const adopted = await liveCodex("adopted");

    const managed = await liveCodex("managed", LIVE_RECENT, {
      originator: "omnyo",
    });

    const root = path.join(home.codexHome, "sessions");
    const { host, listeners } = watchHarness();

    try {
      await host.experimental_call(
        "liveScan",
        liveScanInput([sessionHash("codex", "adopted")]),
      );
      await listeners.get(root)!({
        kind: "changed",
        changes: [
          { path: adopted, type: "update" },
          { path: managed, type: "update" },
          {
            path: path.join(
              root,
              ".OMNYO-PROTECTED",
              "rollout-protected.jsonl",
            ),
            type: "create",
          },
          {
            path: path.join(home.homeDir, "rollout-outside.jsonl"),
            type: "create",
          },
        ],
      });
      expect(host.experimental_getSignals()).toEqual([]);
    } finally {
      await host.experimental_dispose();
    }
  });

  it("reconciles after dropped events and reports watch failures before reattaching", async () => {
    await liveCodex("initial");
    const root = path.join(home.codexHome, "sessions");
    const { host, listeners, watch, dispose } = watchHarness();

    try {
      await host.experimental_call("liveScan", liveScanInput());
      const missed = await liveCodex("missed");
      await listeners.get(root)!({ kind: "rescan-required" });

      const reconciled = await host.experimental_call(
        "liveScan",
        liveScanInput(),
      );

      expect(reconciled.chats.map((chat) => chat.sourcePath)).toContain(missed);
      expect(watch).toHaveBeenCalledTimes(1);

      await listeners.get(root)!({
        kind: "watch-error",
        message: "fixture failure",
      });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(dispose).toHaveBeenCalledWith(root);
      await expect(
        host.experimental_call("liveScan", liveScanInput()),
      ).rejects.toThrow("watching is unavailable");
      await host.experimental_call("liveScan", liveScanInput());
      expect(watch).toHaveBeenCalledTimes(2);
    } finally {
      await host.experimental_dispose();
    }
  });

  it("treats a failed subscription as unavailable and retries on refresh", async () => {
    await liveCodex("initial");
    const { host, watch } = watchHarness();
    watch.mockRejectedValueOnce(new Error("watch unavailable"));

    try {
      await expect(
        host.experimental_call("liveScan", liveScanInput()),
      ).rejects.toThrow("watching is unavailable");
      const retried = await host.experimental_call("liveScan", liveScanInput());
      expect(retried.chats).toHaveLength(1);
      expect(watch).toHaveBeenCalledTimes(2);
    } finally {
      await host.experimental_dispose();
    }
  });

  it("supports stop, idle expiry and worker disposal", async () => {
    await liveCodex("initial");
    const root = path.join(home.codexHome, "sessions");
    const { host, listeners, watch, dispose } = watchHarness();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      await host.experimental_call("liveScan", liveScanInput());
      const stoppedListener = listeners.get(root)!;
      expect(await host.experimental_call("stopLive", {})).toBeNull();
      await stoppedListener({ kind: "rescan-required" });
      expect(host.experimental_getSignals()).toEqual([]);
      expect(dispose).toHaveBeenCalledTimes(1);

      await host.experimental_call("liveScan", liveScanInput());
      await vi.advanceTimersByTimeAsync(LIVE_WATCH_IDLE_MS);
      expect(dispose).toHaveBeenCalledTimes(2);
      expect(listeners.size).toBe(0);
      await host.experimental_call("liveScan", liveScanInput());
      expect(watch).toHaveBeenCalledTimes(3);
    } finally {
      await host.experimental_dispose();
      vi.useRealTimers();
    }

    expect(listeners.size).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(3);
  });
});
