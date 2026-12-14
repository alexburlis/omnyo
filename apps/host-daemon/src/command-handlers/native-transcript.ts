import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  type VerifiedNativeTranscript,
  nativeTranscriptResultSchema,
} from "@omnyo/host-daemon-contract";
import { codexRolloutPaths, codexRollout } from "../native-session-removal.js";
import {
  resolveRuntimeBridgeLaunch,
  type CommandOf,
  type CommandDispatchOptions,
} from "../command-dispatch-support.js";

type Probe = CommandOf<"host.native_transcript_v1">;

const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;

const hash = (v: string | Buffer) =>
  createHash("sha256").update(v).digest("hex");

function verify(value: unknown): asserts value {
  if (!value) throw new Error("Cannot verify transcript boundary");
}

async function resolveTranscript(env: NodeJS.ProcessEnv, command: Probe) {
  const home = env.HOME || env.USERPROFILE || homedir();

  if (command.provider === "codex") {
    const root = env.CODEX_HOME || join(home, ".codex");
    verify(
      !root.split(/[\\/]/u).some((p) => p.toLowerCase() === ".omnyo-protected"),
    );
    const paths = await codexRolloutPaths(root, command.nativeId);
    verify(paths && paths !== "preserved");
    verify(
      !paths[0]
        .split(/[\\/]/u)
        .some((p) => p.toLowerCase() === ".omnyo-protected"),
    );
    const candidate = await codexRollout(paths);
    verify(candidate?.file === paths[0]);

    return candidate.file;
  }

  const dir = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  verify(
    !dir.split(/[\\/]/u).some((p) => p.toLowerCase() === ".omnyo-protected") &&
      (await realpath(dir)) === dir,
  );
  const matches: string[] = [];

  for (const p of await readdir(dir, { withFileTypes: true })) {
    if (!p.isDirectory() || p.name.toLowerCase() === ".omnyo-protected")
      continue;
    const candidate = join(dir, p.name, command.nativeId + ".jsonl");

    try {
      if ((await realpath(candidate)) === candidate) matches.push(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  verify(matches.length === 1);

  return matches[0]!;
}

const lines = (data: Buffer) =>
  data
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((s) => z.record(z.string(), z.unknown()).parse(JSON.parse(s)));

export async function inspectTranscript(
  path: string,
  command: Pick<
    Probe,
    "provider" | "nativeId" | "sourceId" | "workspaceContext" | "from"
  >,
  account: string,
  version: string,
): Promise<VerifiedNativeTranscript> {
  verify(
    !path.split(/[\\/]/u).some((p) => p.toLowerCase() === ".omnyo-protected") &&
      (await realpath(path)) === path,
  );

  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );

  try {
    const before = await file.stat();
    verify(
      before.isFile() &&
        before.nlink === 1 &&
        before.size <= MAX_TRANSCRIPT_BYTES,
    );
    const data = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read(data);
    const after = await file.stat();
    verify(
      bytesRead === before.size &&
        before.size === after.size &&
        before.mtimeMs === after.mtimeMs,
    );
    const bytes = data.subarray(0, bytesRead);
    const [length, digest] = command.from?.split(":") ?? [];
    const offset = length ? Number(length) : bytesRead;
    verify(
      bytes.at(-1) === 10 &&
        offset <= bytesRead &&
        (!digest || hash(bytes.subarray(0, offset)) === digest),
    );
    const codex = command.provider === "codex";
    const rows = lines(bytes.subarray(0, offset));
    const first = rows[0];
    verify(first);

    const meta = codex
      ? z.record(z.string(), z.unknown()).parse(first.payload)
      : first;

    verify(
      (codex
        ? first.type === "session_meta" && meta.id === command.sourceId
        : meta.sessionId === command.sourceId) &&
        meta.cwd === command.workspaceContext.workspacePath &&
        meta.accountEmail === account,
    );

    if (command.nativeId !== command.sourceId)
      verify(
        !codex &&
          command.from &&
          (bytesRead > offset ||
            rows.some(
              (r) => r.sessionId === command.nativeId && r.cwd === meta.cwd,
            )),
      );
    const turns: VerifiedNativeTranscript["turns"] = [];
    let user: { text: string; startedAt: number } | null = null;
    let size = 0;

    for (const row of lines(bytes.subarray(offset))) {
      const timestamp = Date.parse(z.string().parse(row.timestamp));
      verify(Number.isFinite(timestamp));

      if (codex) verify(row.type === "response_item");
      else verify(row.sessionId === command.nativeId && row.cwd === meta.cwd);

      const item = z
        .object({
          role: z.enum(["user", "assistant"]),
          content: z.union([
            z.string(),
            z.array(
              z.object({
                type: z.enum(["text", "input_text", "output_text"]),
                text: z.string(),
              }),
            ),
          ]),
        })
        .parse(codex ? row.payload : row.message);

      const text =
        typeof item.content === "string"
          ? item.content
          : item.content.map((c) => c.text).join("\n");

      size += Buffer.byteLength(text);
      verify(text && size <= 1_000_000);

      if (item.role === "user") {
        verify(!user);
        user = { text, startedAt: timestamp };
      } else {
        verify(user && timestamp >= user.startedAt);
        turns.push({
          id: hash(
            JSON.stringify([
              command.nativeId,
              command.from,
              turns.length,
              user,
              text,
            ]),
          ),
          startedAt: user.startedAt,
          completedAt: timestamp,
          userText: user.text,
          assistantText: text,
        });
        user = null;
      }
    }

    verify(!user);

    return {
      status: "verified",
      version,
      boundary: bytesRead + ":" + hash(bytes),
      accountDigest: hash(command.sourceId + ":" + account),
      turns,
    };
  } finally {
    await file.close();
  }
}

export async function readNativeTranscript(
  command: Probe,
  options: CommandDispatchOptions,
) {
  try {
    verify(command.bridgeLaunch.pluginId === "provider-" + command.provider);

    const result = await options.providerHealth({
      providerId: command.provider,
      bridgeLaunch: await resolveRuntimeBridgeLaunch(
        command.bridgeLaunch,
        options,
      ),
    });

    verify(
      result.supported &&
        result.health.status === "ready" &&
        result.health.accountEmail &&
        result.health.installedVersion,
    );

    const path = await resolveTranscript(
      options.runtimeManager.getShellEnv(),
      command,
    );

    return nativeTranscriptResultSchema.parse(
      await inspectTranscript(
        path,
        command,
        result.health.accountEmail,
        result.health.installedVersion,
      ),
    );
  } catch {
    return { status: "unavailable" as const };
  }
}
