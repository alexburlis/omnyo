import { once } from "node:events";
import {
  mkdtemp,
  realpath,
  stat,
  writeFile,
  rm,
  chmod,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import {
  runConfinedAsk,
  rejectAmbientConfinement,
  launchIsolatedAsk,
  type AskTransport,
} from "./protected-ask.js";

const scope = {
  kind: "private-ask" as const,
  operationId: randomUUID(),
  manifestDigest: "a".repeat(64),
  hostId: "host",
  identity: "dir",
};

const request = {
  role: "Review",
  question: "Inspect",
  executionConfinement: scope,
  model: "fixture",
  control: { kind: "sandbox" as const, workspaceNetworkAccess: false },
  sources: [{ id: "excerpt", revision: "m1", text: "selected only" }],
};

it("uses fresh ephemeral Codex sessions, rechecks before every handoff and never restores hidden history", async () => {
  const starts: unknown[] = [];
  const turns: unknown[] = [];
  let valid = true;

  const transport: AskTransport = {
    verify: () => {
      if (!valid) throw new Error("revoked");

      return true;
    },
    async start(params) {
      starts.push(params);

      return { threadId: "session-" + starts.length };
    },
    async turn(params) {
      turns.push(params);

      return "answer";
    },
  };

  expect(await runConfinedAsk(transport, request)).toBe("answer");
  expect(starts[0]).toMatchObject({
    sandbox: "read-only",
    approvalPolicy: "never",
    ephemeral: true,
    dynamicTools: [],
    config: { "memories.use_memories": false, "agents.enabled": false },
  });
  expect(turns[0]).toMatchObject({
    threadId: "session-1",
    sandboxPolicy: { type: "readOnly", networkAccess: false },
  });
  expect(JSON.stringify(turns[0])).toContain("selected only");

  const next = {
    ...request,
    executionConfinement: {
      ...scope,
      operationId: randomUUID(),
      manifestDigest: "b".repeat(64),
    },
    sources: [],
  };

  await runConfinedAsk(transport, next);
  expect(turns[1]).toMatchObject({ threadId: "session-2" });
  expect(JSON.stringify(turns[1])).not.toContain("selected only");
  await expect(
    runConfinedAsk(
      {
        ...transport,
        async start() {
          valid = false;

          return { threadId: "revoked" };
        },
      },
      request,
    ),
  ).rejects.toThrow("revoked");
  expect(turns).toHaveLength(2);
  valid = true;
  await expect(
    runConfinedAsk(
      {
        ...transport,
        async turn() {
          valid = false;

          return "hidden";
        },
      },
      request,
    ),
  ).rejects.toThrow("revoked");
  expect(() =>
    rejectAmbientConfinement({ executionConfinement: scope }),
  ).toThrow("isolated");
  await expect(
    runConfinedAsk(transport, {
      ...request,
      control: {
        kind: "profile",
        workspaceProfile: "broad",
        workspaceAllowed: true,
        fullAccessAllowed: true,
      },
    }),
  ).rejects.toThrow("isolated");
  expect(starts).toHaveLength(3);
});

it.runIf(process.platform === "darwin")(
  "passes selected input over pipes while the isolated host denies ambient reads and writes",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "bot-ask-")));

    try {
      await chmod(root, 0o700);
      await writeFile(join(root, "foreign"), "private\n");
      const dir = await stat(root, { bigint: true });

      const child = await launchIsolatedAsk(
        "/bin/dash",
        root,
        {
          ...scope,
          identity: [dir.dev, dir.ino, dir.birthtimeNs].join("-"),
        },
        [
          "-c",
          `read -r selected || exit 5
      printf '%s' "$selected"
      if read -r value < foreign; then exit 6; fi
      if echo value > write; then exit 7; fi
      exit 0`,
        ],
      );

      let result = "",
        error = "";

      child.stdout.on("data", (data) => (result += data));
      child.stderr.on("data", (data) => (error += data));
      const exit = once(child, "close");
      child.stdin.end("selected-only\n");
      const [code, signal] = await exit;
      expect({ code, signal }, error).toEqual({ code: 0, signal: null });
      expect(result).toBe("selected-only");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
