import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  execPortableFile,
  hasInteractiveWindowsSession,
  inspectDirectoryProcesses,
} from "@omnyo/process-utils";
import {
  beginAntigravityLaunch,
  removeAntigravitySessions,
} from "./antigravity-session-removal.js";
import { removeNativeSessions } from "./native-session-removal.js";

vi.mock("@omnyo/process-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/process-utils")>()),
  hasInteractiveWindowsSession: vi.fn(async () => true),
  inspectDirectoryProcesses: vi.fn(),
}));

const id = randomUUID();

const other = randomUUID();

const threadId = "thr_agy";

const sessions = {
  providerId: "acp-antigravity",
  sessionIds: [id],
  requireLaunchReceipt: true,
} as const;

const launch = {
  pluginId: "omnyo--provider-acp-next",
  providerOptions: {
    acpDialect: "antigravity",
    acpLaunchSpec: { command: "agy", args: ["acp"], env: {} },
  },
};

const fixture = "#!/bin/sh\nexit 1\n";

const digests = new Set([createHash("sha256").update(fixture).digest("hex")]);

let home: string;

let root: string;

let database: string;

let neighbor: string;

function scope() {
  return {
    home,
    threadId,
    dataDir: home,
    env: { HOME: home, PATH: home },
    sessions: { ...sessions, sessionIds: [id] },
  };
}

function begin() {
  return beginAntigravityLaunch({
    ...scope(),
    bridgeLaunch: launch,
    contributedEnv: [],
  });
}

beforeEach(async () => {
  home = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-agy-")),
  );
  root = path.join(home, ".gemini", "antigravity-cli");
  database = path.join(root, "conversations", id + ".db");
  neighbor = path.join(root, "conversations", other + ".db");
  await fs.mkdir(path.dirname(database), { recursive: true });
  await fs.writeFile(path.join(home, "agy"), fixture, { mode: 0o700 });
  vi.mocked(inspectDirectoryProcesses).mockResolvedValue({ kind: "idle" });
});

afterEach(async () => {
  vi.resetAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

async function owned() {
  await fs.writeFile(neighbor, "keep");
  const save = await begin();
  await fs.writeFile(database, "synthetic");
  await save(id);
}

function list(ids: string[]) {
  return [
    "Saved conversations: " + ids.length + " (total 1 MB)",
    "ID SIZE MODIFIED STATUS TITLE",
    ...ids.map((s) => s + " 1 KB 2026-10-10 12:05 idle (untitled)"),
  ].join("\n");
}

const preview = [
  "Matched 1 main conversation(s) and 0 subagent(s) to delete (1 KB on disk):",
  "ID SIZE MODIFIED ROLE TITLE",
  id + " 1 KB 2026-10-10 main (untitled)",
].join("\n");

function provider(
  options: {
    preview?: string;
    before?: string;
    after?: string;
    onPreview?: () => Promise<void>;
    onClean?: () => Promise<void>;
  } = {},
) {
  let cleaned = false;

  const run = vi.fn<typeof execPortableFile>(async (_cmd, args) => {
    let stdout = "";

    if (args[1] === "list")
      stdout = cleaned
        ? (options.after ?? list([other]))
        : (options.before ?? list([id, other]));
    else if (args[2] === "--dry-run") {
      await options.onPreview?.();
      stdout = options.preview ?? preview;
    } else if (args[2] === "--yes") {
      cleaned = true;

      if (options.onClean) await options.onClean();
      else await fs.unlink(database);
    } else throw new Error("unexpected command");

    return { stdout, stderr: "" };
  });

  return { digests, run };
}

it("preserves sessions without invoking cleanup on a background worker", async () => {
  vi.mocked(hasInteractiveWindowsSession).mockResolvedValueOnce(false);
  const installation = provider();
  const result = await removeAntigravitySessions(scope(), installation);
  expect(hasInteractiveWindowsSession).toHaveBeenCalledOnce();
  expect(result.preservedSessionIds).toEqual([id]);
  expect(result.antigravityRemovedSessionIds).toEqual([]);
  expect(installation.run).not.toHaveBeenCalled();
});

it("does not grant authority to historical sessions or a different Omnyo owner", async () => {
  await owned();
  const installation = provider();

  const result = await removeAntigravitySessions(
    {
      ...scope(),
      threadId: "thr_another",
      sessions: { ...sessions, sessionIds: [id, other] },
    },
    installation,
  );

  expect(result).toEqual({
    antigravityHolds: [
      { sessionId: id, reason: "not-exclusive" },
      { sessionId: other, reason: "unverified-location" },
    ],
    preserved: 2,
    preservedSessionIds: [id, other],
    antigravityRemovedSessionIds: [],
  });
  expect(installation.run).not.toHaveBeenCalled();
});

it("refuses preexisting IDs, non-default launches and alternate stores", async () => {
  await fs.writeFile(database, "historic");
  const save = await begin();
  await expect(save(id)).rejects.toThrow("not a new local launch");
  const args = { ...scope(), bridgeLaunch: launch, contributedEnv: [] };
  await expect(
    beginAntigravityLaunch({
      ...args,
      contributedEnv: [{ name: "GEMINI_CLI_HOME" }],
    }),
  ).rejects.toThrow();
  await expect(
    beginAntigravityLaunch({
      ...args,
      bridgeLaunch: { ...launch, pluginId: "other" },
    }),
  ).rejects.toThrow();
  await expect(
    beginAntigravityLaunch({
      ...args,
      bridgeLaunch: {
        ...launch,
        providerOptions: {
          acpDialect: "antigravity",
          acpLaunchSpec: {
            command: "agy",
            args: ["acp", "--gemini-dir", "/elsewhere"],
            env: {},
          },
        },
      },
    }),
  ).rejects.toThrow();
});

it("keeps live removal disabled for an installation without isolated native proof", async () => {
  await owned();
  const { env } = scope();
  expect(
    await removeNativeSessions(
      { ...sessions, sessionIds: [id] },
      home,
      home,
      env,
      threadId,
    ),
  ).toMatchObject({
    antigravityHolds: [{ sessionId: id, reason: "unsupported-provider" }],
    antigravityRemovedSessionIds: [],
  });
  await expect(fs.readFile(database, "utf8")).resolves.toBe("synthetic");
});

it.each([
  "replacement",
  "link",
  "sidecar",
  "brain",
  "backup",
  "wrong-home",
  "other-executable",
] as const)("preserves %s without invoking the provider", async (kind) => {
  await owned();
  const args = scope();
  const installation = provider();

  if (kind === "replacement" || kind === "link") {
    await fs.rename(database, database + ".old");

    if (kind === "replacement") await fs.writeFile(database, "different");
    else await fs.symlink(neighbor, database);
  }

  if (kind === "sidecar") await fs.writeFile(database + "-wal", "busy");

  if (kind === "brain")
    await fs.mkdir(path.join(root, "brain", id, "media"), { recursive: true });

  if (kind === "backup") {
    await fs.mkdir(path.join(root, "conversations_precompact"));
    await fs.writeFile(
      path.join(root, "conversations_precompact", id + ".db"),
      "backup",
    );
  }

  if (kind === "wrong-home") args.env.HOME = path.join(home, "another");

  if (kind === "other-executable")
    await fs.appendFile(path.join(home, "agy"), "# changed");
  const result = await removeAntigravitySessions(args, installation);
  expect(result.preservedSessionIds).toEqual([id]);
  expect(installation.run).not.toHaveBeenCalled();
});

it("verifies exactly one idle ID with the provider and checks the neighboring conversation after restart", async () => {
  await owned();
  const installation = provider();

  const result = await removeAntigravitySessions(
    {
      ...scope(),
      sessions: { ...sessions, sessionIds: [id, id, other] },
    },
    installation,
  );

  expect(result).toEqual({
    antigravityHolds: [{ sessionId: other, reason: "unverified-location" }],
    preserved: 1,
    preservedSessionIds: [other],
    antigravityRemovedSessionIds: [id],
  });
  expect(installation.run.mock.calls.map(([, args]) => args)).toEqual([
    ["conversations", "list", "--limit", "0"],
    ["conversations", "clean", "--dry-run", id],
    ["conversations", "clean", "--yes", id],
    ["conversations", "list", "--limit", "0"],
  ]);
  await expect(fs.readFile(neighbor, "utf8")).resolves.toBe("keep");
});

it.each([
  "wrong-id",
  "child",
  "unknown",
  "changed",
  "active",
  "new-sidecar",
] as const)("does not issue clean --yes for %s", async (kind) => {
  await owned();

  const installation = provider({
    before:
      kind === "active"
        ? list([id, other]).replace("idle", "active")
        : list([id, other]),
    preview:
      kind === "wrong-id"
        ? preview.replace(id, other)
        : kind === "child"
          ? preview + "\n" + other + " 1 KB 2026-10-10 subagent (untitled)"
          : kind === "unknown"
            ? "cannot inspect"
            : preview,
    onPreview: async () => {
      if (kind === "changed") await fs.appendFile(database, "new work");

      if (kind === "new-sidecar")
        await fs.writeFile(database + "-shm", "in use");
    },
  });

  const result = await removeAntigravitySessions(scope(), installation);
  expect(result.preservedSessionIds).toEqual([id]);
  expect(
    installation.run.mock.calls.some(([, args]) => args.includes("--yes")),
  ).toBe(false);
});

it.each([
  "retained",
  "stale-index",
  "artifact",
  "neighbor-missing",
  "provider-error",
] as const)("holds %s after the provider mutation", async (kind) => {
  await owned();

  const installation = provider({
    after:
      kind === "stale-index"
        ? list([id, other])
        : kind === "neighbor-missing"
          ? "No saved conversations found."
          : list([other]),
    onClean: async () => {
      if (kind === "provider-error") throw new Error("private provider output");

      if (kind !== "retained") await fs.unlink(database);

      if (kind === "artifact")
        await fs.mkdir(path.join(root, "brain", id), { recursive: true });
    },
  });

  const result = await removeAntigravitySessions(scope(), installation);
  expect(result.antigravityHolds).toEqual([
    { sessionId: id, reason: "unconfirmed" },
  ]);
  expect(result.antigravityRemovedSessionIds).toEqual([]);
});

it.each(["single", "missing-footer", "extra-child"])(
  "requires the complete one-target public preview (%s)",
  async (kind) => {
    await owned();

    const installation = provider({
      preview: [
        "Matched 1 conversation(s) to delete (4.0 KB on disk):",
        "  ID SIZE MODIFIED ROLE TITLE",
        "  " + id + " 4.0 KB 2026-10-10 main (untitled)",
        ...(kind === "extra-child"
          ? ["  " + other + " 1 KB 2026-10-10 child (untitled)"]
          : []),
        ...(kind === "missing-footer"
          ? []
          : ["Dry run only; no changes made."]),
      ].join("\n"),
    });

    const result = await removeAntigravitySessions(scope(), installation);
    expect(result.antigravityRemovedSessionIds).toEqual(
      kind === "single" ? [id] : [],
    );
    expect(
      installation.run.mock.calls.some(([, args]) => args.includes("--yes")),
    ).toBe(kind === "single");
  },
);

it("allows an in-place update to a verified binary while rejecting mid-operation swaps", async () => {
  await owned();
  const binary = path.join(home, "agy");
  const updated = "#!/bin/sh\n# verified update\nexit 1\n";
  await fs.writeFile(binary, updated, { mode: 0o700 });
  const updatedDigest = createHash("sha256").update(updated).digest("hex");

  const midSwap = provider({
    onPreview: async () => {
      await fs.writeFile(binary, fixture, { mode: 0o700 });
    },
  });

  const swapResult = await removeAntigravitySessions(scope(), {
    ...midSwap,
    digests: new Set([updatedDigest]),
  });

  expect(swapResult.antigravityRemovedSessionIds).toEqual([]);
  expect(
    midSwap.run.mock.calls.some(([, args]) => args.includes("--yes")),
  ).toBe(false);

  await fs.writeFile(binary, updated, { mode: 0o700 });
  const ok = provider();

  const result = await removeAntigravitySessions(scope(), {
    ...ok,
    digests: new Set([updatedDigest]),
  });

  expect(result.antigravityHolds).toEqual([]);
  expect(result.antigravityRemovedSessionIds).toEqual([id]);
});

const native = process.env.OMNYO_TEST_AGY_PATH;

it.runIf(process.platform === "darwin" && !!native)(
  "probes one installed agy in an offline, disposable Mac store with an untouched control",
  { timeout: 90_000 },
  async () => {
    const executable = await fs.realpath(native!);
    expect(path.basename(executable)).toBe("agy");
    expect(home.startsWith("/private/")).toBe(true);
    const hash = createHash("sha256");

    for await (const chunk of createReadStream(executable)) hash.update(chunk);
    const sha256 = hash.digest("hex");
    await fs.unlink(path.join(home, "agy"));
    await fs.symlink(executable, path.join(home, "agy"));

    const { inspectDirectoryProcesses: inspect } = await vi.importActual<
      typeof import("@omnyo/process-utils")
    >("@omnyo/process-utils");

    vi.mocked(inspectDirectoryProcesses).mockImplementation(inspect);

    const save = await begin();

    for (const file of [database, neighbor]) {
      const db = new DatabaseSync(file);

      try {
        db.exec("PRAGMA user_version = 1");
      } finally {
        db.close();
      }
    }

    const original = await fs.readFile(neighbor);
    await save(id);

    const profile = [
      "(version 1)(allow default)(deny network*)",
      '(deny file-read* (subpath "/Users"))',
      "(allow file-read* (literal " + JSON.stringify(executable) + "))",
      "(deny file-write*)",
      "(allow file-write* (subpath " + JSON.stringify(home) + "))",
      '(deny mach-lookup (global-name "com.apple.securityd"))',
    ].join("\n");

    const result = await removeAntigravitySessions(scope(), {
      run: (cmd, args, opts) =>
        execPortableFile(
          "/usr/bin/sandbox-exec",
          ["-p", profile, cmd, ...args],
          opts,
        ),
    });

    expect(result.antigravityHolds, "Unproven agy digest " + sha256).toEqual(
      [],
    );
    expect(result.antigravityRemovedSessionIds).toEqual([id]);
    await expect(fs.readFile(neighbor)).resolves.toEqual(original);
    await expect(fs.lstat(database)).rejects.toMatchObject({ code: "ENOENT" });
  },
);
