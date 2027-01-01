import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  execPortableFile,
  hasInteractiveWindowsSession,
  resolveExecutable,
} from "@omnyo/process-utils";
import type { HostDaemonCommandResult } from "@omnyo/host-daemon-contract";
import { z } from "zod";
import type { CommandOf } from "./command-dispatch-support.js";
import { checkedPath, requireIdle } from "./native-session-path.js";

type Sessions = Extract<
  NonNullable<CommandOf<"thread.storage.delete">["nativeSessions"]>,
  { providerId: "acp-antigravity" }
>;

type Cleanup = NonNullable<
  HostDaemonCommandResult<"thread.storage.delete">["nativeSessionCleanup"]
>;

type Hold = NonNullable<Cleanup["antigravityHolds"]>[number];

type Scope = {
  home: string;
  env: NodeJS.ProcessEnv;
  dataDir: string;
  threadId: string | undefined;
};

const verifiedBinaries: ReadonlySet<string> = new Set([
  "7cd27f5a70f4ac8987f71f63bd46cea9be4eb02eb7782495dce665c7b37adc11",
  "e130e3cffb6889ae5ecde7e156f88d1cad228d453c9ee1992970f64865998dd8",
  "9c31842f91de3cdf2ea6569debb2d22784ba75cefe0d7fc010c1153be94e2acd",
]);

const launchSpec = z.object({
  acpDialect: z.literal("antigravity"),
  acpLaunchSpec: z.object({
    command: z.literal("agy"),
    args: z.tuple([z.literal("acp")]),
    env: z.object({}).strict(),
    cwd: z.never().optional(),
    modelCli: z.never().optional(),
    reasoningCli: z.never().optional(),
    permissionCli: z
      .object({
        full: z.tuple([z.literal("--dangerously-skip-permissions")]),
        insertAfterArgs: z.literal(1),
      })
      .strict()
      .optional(),
  }),
});

const locationEnv = /^(?:GEMINI_|ANTIGRAVITY_|AGY_)/i;

const receiptSchema = z
  .object({
    threadId: z.string().min(1),
    sessionId: z.uuid(),
    root: z.string(),
    store: z.string(),
    database: z.string(),
    executable: z.string(),
    installation: z.string(),
  })
  .strict();

function identity(stat: Stats | null) {
  if (!stat || !stat.ino || !stat.birthtimeMs)
    throw new Error("Missing session identity");

  return [stat.ino, stat.birthtimeMs].join("/");
}

function snapshot(stat: Stats | null) {
  return [identity(stat), stat?.size, stat?.mtimeMs, stat?.ctimeMs].join("/");
}

function receiptDir(dataDir: string) {
  return path.join(dataDir, "antigravity-launches");
}

async function resolveStore({ home, env }: Pick<Scope, "home" | "env">) {
  if (
    !path.isAbsolute(home) ||
    env.HOME !== home ||
    Object.keys(env).some((name) => locationEnv.test(name)) ||
    !env.PATH?.split(path.delimiter).every((part) => path.isAbsolute(part))
  ) {
    throw new Error("Unverified Antigravity home");
  }

  const binary = resolveExecutable("agy", { cwd: home, env });

  if (!binary) throw new Error("Missing Antigravity executable");
  const executable = await fs.realpath(binary);
  const installation = snapshot(await checkedPath(executable));
  const root = path.join(home, ".gemini", "antigravity-cli");

  return { executable, installation, root };
}

function databasePath(root: string, id: string) {
  return path.join(root, "conversations", id + ".db");
}

function sameStoreLocation(
  a: Awaited<ReturnType<typeof resolveStore>>,
  b: Awaited<ReturnType<typeof resolveStore>>,
) {
  return a.root === b.root && a.executable === b.executable;
}

function sameInstallation(
  a: Awaited<ReturnType<typeof resolveStore>>,
  b: Awaited<ReturnType<typeof resolveStore>>,
) {
  return sameStoreLocation(a, b) && a.installation === b.installation;
}

export async function beginAntigravityLaunch(args: {
  threadId: string;
  dataDir: string;
  bridgeLaunch: { pluginId: string; providerOptions: unknown };
  contributedEnv: readonly { name: string }[];
  env: NodeJS.ProcessEnv;
  home?: string;
}) {
  if (
    args.bridgeLaunch.pluginId !== "omnyo--provider-acp-next" ||
    !launchSpec.safeParse(args.bridgeLaunch.providerOptions).success ||
    args.contributedEnv.some(
      ({ name }) => /^(?:HOME|PATH)$/i.test(name) || locationEnv.test(name),
    )
  ) {
    throw new Error("Unverified Antigravity launch");
  }

  const scope = { env: args.env, home: args.home ?? os.homedir() };
  const location = await resolveStore(scope);
  const conversations = path.join(location.root, "conversations");
  const before = await checkedPath(conversations, true);

  const existing = new Set<string>();

  if (before) {
    let scanned = 0;

    for await (const entry of await fs.opendir(conversations)) {
      if (++scanned > 100_000)
        throw new Error("Unbounded Antigravity inventory");
      existing.add(entry.name.slice(0, 36).toLowerCase());
    }
  }

  const started = Math.floor(Date.now() / 1000) * 1000;

  return async (sessionId: string) => {
    z.uuid().parse(sessionId);

    if (
      sessionId !== sessionId.toLowerCase() ||
      existing.has(sessionId) ||
      !sameInstallation(location, await resolveStore(scope))
    ) {
      throw new Error("Antigravity session is not a new local launch");
    }

    const store = identity(await checkedPath(conversations, true));
    const stat = await checkedPath(databasePath(location.root, sessionId));

    if (
      (before && store !== identity(before)) ||
      !stat ||
      Math.ceil(stat.birthtimeMs) < started
    ) {
      throw new Error("Unverified Antigravity session creation");
    }

    const record = receiptSchema.parse({
      sessionId,
      threadId: args.threadId,
      ...location,
      store,
      database: identity(stat),
    });

    const dir = receiptDir(args.dataDir);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    identity(await checkedPath(dir, true));
    await fs.writeFile(
      path.join(dir, sessionId + ".json"),
      JSON.stringify(record),
      { flag: "wx", mode: 0o600 },
    );
  };
}

async function digest(file: string) {
  const hash = createHash("sha256");

  for await (const chunk of createReadStream(file)) hash.update(chunk);

  return hash.digest("hex");
}

async function hasCompanions(root: string, id: string) {
  const file = databasePath(root, id);
  const backup = path.join(root, "conversations_precompact", id + ".db");

  const companions = await Promise.all([
    checkedPath(path.join(root, "brain", id), true),
    checkedPath(backup),
    ...[file, backup].flatMap((base) =>
      ["-wal", "-shm", "-journal"].map((ext) => checkedPath(base + ext)),
    ),
  ]);

  return companions.some(Boolean);
}

function listConversations(output: string) {
  const result = new Map<string, string>();

  if (output.trim() === "No saved conversations found.") return result;

  const [summary, header, ...lines] = output
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const count = /^Saved conversations: (\d+) \(total .+\)$/.exec(summary ?? "");

  if (
    !count ||
    Number(count[1]) !== lines.length ||
    !/^ID\s+SIZE\s+MODIFIED\s+STATUS\s+TITLE$/.test(header ?? "")
  )
    return;

  for (const line of lines) {
    const row =
      /^(\S+)\s+[\d.]+\s*\w+\s+\d{4}-\d\d-\d\d \d\d:\d\d\s+(idle|active)\b/.exec(
        line,
      );

    if (!row || !z.uuid().safeParse(row[1]).success || result.has(row[1]!))
      return;
    result.set(row[1]!, row[2]!);
  }

  return result;
}

function exactPreview(output: string, id: string) {
  const [summary, header, row, ...extra] = output
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return (
    ((/^Matched 1 conversation\(s\) to delete \([\d.]+ \w+ on disk\):$/.test(
      summary ?? "",
    ) &&
      extra.length === 1 &&
      extra[0] === "Dry run only; no changes made.") ||
      (/^Matched 1 main conversation\(s\) and 0 subagent\(s\) to delete \([\d.]+ \w+ on disk\):$/.test(
        summary ?? "",
      ) &&
        extra.length === 0)) &&
    /^ID\s+SIZE\s+MODIFIED\s+ROLE\s+TITLE$/.test(header ?? "") &&
    /^(\S+)\s+[\d.]+\s*\w+\s+\d{4}-\d\d-\d\d\s+main\b/.exec(row ?? "")?.[1] ===
      id
  );
}

type Installation = {
  digests?: ReadonlySet<string>;
  run: typeof execPortableFile;
};

async function erase(
  scope: Scope,
  id: string,
  installation: Installation,
): Promise<Hold["reason"] | "removed"> {
  let failure: Hold["reason"] = "unverified-location";

  try {
    if (
      !scope.threadId ||
      !z.uuid().safeParse(id).success ||
      id !== id.toLowerCase()
    )
      return failure;
    const owner = path.join(receiptDir(scope.dataDir), id + ".json");
    const stat = await checkedPath(owner);

    if (!stat || stat.size > 8192 || (stat.mode & 0o077) !== 0) return failure;

    const receipt = receiptSchema.parse(
      JSON.parse(await fs.readFile(owner, "utf8")),
    );

    if (receipt.threadId !== scope.threadId || receipt.sessionId !== id)
      return "not-exclusive";
    const { root, executable } = receipt;
    const file = databasePath(root, id);
    const current = await resolveStore(scope);

    if (!sameStoreLocation(receipt, current)) return failure;

    async function checkStore() {
      if (
        !sameInstallation(current, await resolveStore(scope)) ||
        snapshot(stat) !== snapshot(await checkedPath(owner)) ||
        identity(await checkedPath(path.join(root, "conversations"), true)) !==
          receipt.store
      ) {
        throw new Error("Antigravity store changed");
      }
    }

    await checkStore();
    const database = await checkedPath(file);

    if (identity(database) !== receipt.database) return failure;

    if (await hasCompanions(root, id)) return "preserved";
    failure = "unsupported-provider";

    const allowed = installation.digests ?? verifiedBinaries;

    if (!allowed.has(await digest(executable))) return failure;

    async function run(...args: string[]) {
      await checkStore();

      const { stdout, stderr } = await installation.run(
        executable,
        ["conversations", ...args],
        {
          cwd: scope.home,
          env: {
            HOME: scope.home,
            PATH: "/usr/bin:/bin",
            NO_COLOR: "1",
            TERM: "dumb",
          },
          timeout: 15_000,
          maxBuffer: 1024 * 1024,
        },
      );

      if (stderr.trim()) throw new Error("Inconclusive Antigravity operation");

      return stdout;
    }

    const before = listConversations(await run("list", "--limit", "0"));

    if (!before?.has(id)) return "unconfirmed";

    if (before.get(id) !== "idle") return "preserved";

    if (!exactPreview(await run("clean", "--dry-run", id), id))
      return "not-exclusive";
    failure = "preserved";
    await requireIdle(file);
    await checkStore();

    if (
      (await hasCompanions(root, id)) ||
      snapshot(database) !== snapshot(await checkedPath(file))
    )
      return failure;

    failure = "unconfirmed";
    await run("clean", "--yes", id);

    const after = listConversations(await run("list", "--limit", "0"));
    await checkStore();
    before.delete(id);

    if (
      !after ||
      after.size !== before.size ||
      [...before.keys()].some((other) => !after.has(other)) ||
      (await checkedPath(file)) ||
      (await hasCompanions(root, id))
    )
      return failure;

    return "removed";
  } catch {
    return failure;
  }
}

export async function removeAntigravitySessions(
  args: Scope & { sessions: Sessions },
  installation: Installation = {
    run: execPortableFile,
  },
) {
  const antigravityHolds: Hold[] = [];
  const antigravityRemovedSessionIds: string[] = [];
  const allowed = await hasInteractiveWindowsSession();

  for (const sessionId of new Set(args.sessions.sessionIds)) {
    const reason =
      allowed && args.sessions.requireLaunchReceipt === true
        ? await erase(args, sessionId, installation)
        : "unverified-location";

    if (reason === "removed") antigravityRemovedSessionIds.push(sessionId);
    else antigravityHolds.push({ sessionId, reason });
  }

  return {
    preserved: antigravityHolds.length,
    preservedSessionIds: antigravityHolds.map((hold) => hold.sessionId),
    antigravityHolds,
    antigravityRemovedSessionIds,
  };
}
