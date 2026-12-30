import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { once } from "node:events";
import { z } from "zod";

export type Role = "sender" | "origin" | "target";

type Input = { kind: string; [key: string]: unknown };

const result = z.object({
  ready: z.boolean().optional(),
  role: z.string().optional(),
  machine: z.string().optional(),
  free: z.number().optional(),
  path: z.string().optional(),
  sizeBytes: z.number().optional(),
  sha256: z.string().optional(),
  calls: z.array(z.string()).optional(),
  interruptedAt: z.number().optional(),
  offset: z.number().optional(),
  lanBytes: z.number().optional(),
  diskBytes: z.number().optional(),
  resentBytes: z.number().optional(),
  unavailable: z.boolean().optional(),
  edited: z.boolean().optional(),
  failed: z.boolean().optional(),
  cleaned: z.boolean().optional(),
  unexpectedRequests: z.number().optional(),
  maxRSSKiB: z.number(),
});

export type Peer = {
  receive: (input?: Input) => Promise<z.infer<typeof result>>;
  finish: () => Promise<void>;
};

function decode(line: string, sequence: number) {
  const marker = "LAN_RESULT_" + sequence + " ";

  if (!line.startsWith(marker)) throw new Error("Missing peer receipt");
  const parsed = result.parse(JSON.parse(line.slice(marker.length)));

  if (parsed.failed)
    throw new Error("Rehearsal peer failed at step " + sequence);

  return parsed;
}

export function localPeer(
  bundle: string,
  root: string,
  role: Role,
  physical: boolean,
): Peer {
  const child = spawn(
    process.execPath,
    [bundle, root, role, physical ? "physical" : "smoke"],
    {
      stdio: ["pipe", "pipe", "inherit"],
      env: { PATH: process.env.PATH },
      timeout: 80 * 60_000,
    },
  );

  const exit = once(child, "close");

  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();

  let sequence = 0;

  async function receive(input?: Input) {
    if (input) child.stdin.write(JSON.stringify(input) + "\n");
    const line = await lines.next();

    if (line.done) throw new Error("Peer exited without a receipt");

    return decode(line.value, sequence++);
  }

  return {
    receive,
    async finish() {
      child.stdin.end();
      const [last, exited] = await Promise.allSettled([receive(), exit]);

      if (exited.status !== "fulfilled" || exited.value[0] !== 0)
        throw new Error("Peer exited unsuccessfully");

      if (
        last.status !== "fulfilled" ||
        !last.value.cleaned ||
        last.value.unexpectedRequests !== 0
      )
        throw new Error("Peer cleanup incomplete");
    },
  };
}

const absolute = z.string().refine(isAbsolute);

export const remoteConfig = z.object({
  machine: z.string().regex(/^host_[a-z0-9]+$/u),
  node: absolute,
  bundle: absolute,
  scratch: absolute,
});

function terminal(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    if (
      !process.env.OMNYO_THREAD_ID ||
      process.env.OMNYO_LAN_CLI_PROFILE === undefined
    ) {
      reject(
        new Error(
          "Run the terminal rehearsal from an Omnyo chat with an explicit CLI profile",
        ),
      );

      return;
    }

    const env = { ...process.env };
    delete env.OMNYO_SERVER_PORT;
    delete env.OMNYO_HOST_DAEMON_PORT;
    delete env.OMNYO_DATA_DIR;

    if (env.OMNYO_LAN_CLI_PROFILE)
      env.OMNYO_DATA_DIR = env.OMNYO_LAN_CLI_PROFILE;

    const cmd = execFile(
      "omnyo",
      ["terminal", ...args],
      { env, timeout: 32 * 60_000, encoding: "utf8" },
      (error, stdout) => {
        if (error)
          reject(
            new Error(
              "Omnyo terminal " +
                args[0] +
                " failed for the rehearsal peer " +
                (args[1]?.startsWith("term_") ? args[1] : "") +
                " (code " +
                error.code +
                ")",
            ),
          );
        else resolve(stdout);
      },
    );

    cmd.stdin?.end(input);
  });
}

// SAFETY: Standalone peers use only the verified bundle in managed scratch, never a project shell or a live daemon.
export async function remotePeer(
  bundle: string,
  role: Exclude<Role, "origin">,
  config: z.infer<typeof remoteConfig>,
  physical: boolean,
): Promise<Peer> {
  const sha = createHash("sha256")
    .update(await readFile(bundle))
    .digest("hex");

  const script =
    'stty -echo -icanon min 1 time 0; test "$(/usr/bin/shasum -a 256 "$2" | cut -d" " -f1)" = "$3"; exec env -i PATH=/usr/bin:/bin OMNYO_REHEARSAL_PRIVATE_INPUT=1 "$1" "$2" "$4" "$5" "$6"';

  const session = z
    .object({ id: z.string(), hostId: z.literal(config.machine) })
    .parse(
      JSON.parse(
        await terminal([
          "create",
          "--machine",
          config.machine,
          "--json",
          "--",
          "/bin/sh",
          "-ec",
          script,
          "rehearsal",
          config.node,
          config.bundle,
          sha,
          config.scratch,
          role,
          physical ? "physical" : "terminal-smoke",
        ]),
      ),
    );

  const { id } = session;
  let sequence = 0;

  async function receive(input?: Input) {
    // SAFETY: First verify the peer started with terminal echo off. Test grants travel only on stdin.
    if (input) {
      const command = JSON.stringify(input) + "\n";

      if (Buffer.byteLength(command) > 16 * 1024)
        throw new Error("Unexpected control message size");
      await terminal(["send", id, "--stdin", "--json"], command);
    }

    const marker = "LAN_RESULT_" + sequence + " ";
    await terminal([
      "wait",
      id,
      "--regex",
      marker + "[^\\r\\n]+\\r?\\n",
      "--from-start",
      "--timeout",
      physical ? "31m" : "45s",
      "--json",
    ]);

    const page = z
      .object({
        truncated: z.literal(false),
        chunks: z.array(z.object({ dataBase64: z.string() })),
      })
      .parse(JSON.parse(await terminal(["output", id, "--json"])));

    const text = Buffer.concat(
      page.chunks.map((c) => Buffer.from(c.dataBase64, "base64")),
    ).toString();

    const line = text.split(/\r?\n/u).find((row) => row.startsWith(marker));

    return decode(line ?? "", sequence++);
  }

  return {
    receive,
    async finish() {
      const last = await receive({ kind: "finish" });

      const exited = JSON.parse(
        await terminal(["wait", id, "--exit", "--timeout", "1m", "--json"]),
      );

      if (
        !last.cleaned ||
        last.unexpectedRequests !== 0 ||
        exited.exitCode !== 0
      )
        throw new Error("Check managed scratch for peer " + id);
    },
  };
}
