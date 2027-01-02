import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
  TERMINAL_DATA_MAX_BYTES,
} from "@omnyo/domain";
import { makeEnvironment } from "../helpers/command-output-fixtures.js";
import * as nodeWebsocket from "@omnyo/sdk/node-websocket";
import {
  collectLogLines,
  collectLogPayloads,
  getHelpOutput,
  runCliCase,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import {
  registerRunCommand,
  registerTerminalCommands,
  resolveSendData,
} from "../../commands/terminal.js";

const operationId = "09fd2341-2db1-487a-bb84-e7c7179f5a21";

function makeTerminalSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "term-1",
    threadId: "thr-1",
    environmentId: "env-1",
    hostId: "host-1",
    title: "Terminal 1",
    initialCwd: "/tmp/workspace",
    cols: 100,
    rows: 30,
    status: "running",
    exitCode: null,
    closeReason: null,
    createdAt: 1,
    updatedAt: 1,
    lastUserInputAt: null,
    ...overrides,
  };
}

function makeHost(overrides: Record<string, unknown> = {}) {
  return {
    id: "host-1",
    name: "laptop",
    status: "connected",
    lastSeenAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("omnyo run", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerRunCommand(program, () => "http://server");

  const args = ["run", "--machine", "laptop", "--", "git", "branch", "-vv"];

  const env = makeEnvironment({
    id: "env-1",
    hostId: "host-1",
    projectId: "proj-1",
    path: "/repo",
    status: "ready",
  });

  const api = {
    "v1.hosts.$get": [
      makeHost({ availability: "available", executionEnabled: true }),
    ],
    "v1.projects.:id.$get": {
      id: "proj-1",
      sources: [
        { id: "src-1", type: "local_path", hostId: "host-1", path: "/repo" },
      ],
    },
    "v1.environments.$get": [env],
    "v1.terminals.$post": makeTerminalSession(),
    "v1.terminals.:terminalId.output.$get": {
      status: "exited",
      exitCode: 0,
      nextSeq: 1,
      truncated: false,
      chunks: [{ seq: 0, dataBase64: Buffer.from("main").toString("base64") }],
    },
  };

  it("selects the project's ready checkout, preserves argv and returns command output", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const { spies } = await runCliCase({ args, register, api });
    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        target: { kind: "environment", environmentId: "env-1" },
        start: { mode: "argv", argv: ["git", "branch", "-vv"] },
      }),
    });
    expect(write).toHaveBeenCalledWith(Buffer.from("main"));
  });

  it("uses one terminal while waiting for shared admission and streams only command output", async () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const result = api["v1.terminals.:terminalId.output.$get"];

    const output = vi
      .fn()
      .mockResolvedValueOnce({
        ...result,
        status: "starting",
        exitCode: null,
        chunks: [],
        nextSeq: 0,
      })
      .mockResolvedValue(result);

    const { spies } = await runCliCase({
      args: [
        ...args.slice(0, 3),
        "--admission",
        "shared",
        "--operation-id",
        operationId.toUpperCase(),
        "--",
        "build",
        "--admission",
        "child argument",
      ],
      register,
      env: { OMNYO_PROJECT_ID: "proj-1", OMNYO_THREAD_ID: "thr_self" },
      api: {
        ...api,
        "v1.terminals.$post": makeTerminalSession({ status: "starting" }),
        "v1.terminals.:terminalId.output.$get": output,
      },
    });

    const create = spies["v1.terminals.$post"];
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({
      json: expect.objectContaining({
        admission: { mode: "shared", operationId },
        start: {
          mode: "argv",
          argv: ["build", "--admission", "child argument"],
        },
        target: { kind: "environment", environmentId: "env-1" },
      }),
    });
    expect(output).toHaveBeenCalledTimes(2);
    expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
      "term-1",
    );
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith(Buffer.from("main"));
  });

  it.each([
    ["--admission", "shared"],
    ["--operation-id", operationId],
    ["--admission", "invalid", "--operation-id", operationId],
    ["--admission", "exclusive", "--operation-id", "invalid"],
  ])(
    "rejects incomplete or invalid admission before dispatch %#",
    async (...flags) => {
      const create = vi.fn();
      await expect(
        runCliCase({
          args: [...args.slice(0, 3), ...flags, ...args.slice(3)],
          register,
          env: { OMNYO_PROJECT_ID: "proj-1" },
          api: { ...api, "v1.terminals.$post": create },
        }),
      ).rejects.toThrow("process.exit:1");
      expect(create).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        "--operation-id",
      );
    },
  );

  it("uses the current project's registered folder without a checkout", async () => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);

    const { spies } = await runCliCase({
      args: [...args.slice(0, 3), "--source", "src-1", ...args.slice(3)],
      register,
      env: { OMNYO_PROJECT_ID: "proj-1" },
      api: { ...api, "v1.environments.$get": [] },
    });

    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        target: { kind: "host_path", hostId: "host-1", cwd: "/repo" },
        start: { mode: "argv", argv: ["git", "branch", "-vv"] },
      }),
    });
  });

  it.each([
    ["--source", "unknown"],
    ["--source", "src-1", "--environment", "env-1"],
  ])("rejects invalid source selection %s %s", async (...flags) => {
    const create = vi.fn();
    await expect(
      runCliCase({
        args: [...args.slice(0, 3), ...flags, ...args.slice(3)],
        register,
        env: { OMNYO_PROJECT_ID: "proj-1" },
        api: { ...api, "v1.terminals.$post": create },
      }),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  const selectedArgs = (id: string) => [
    "run",
    "--machine",
    "laptop",
    "--environment",
    id,
    "--",
    "git",
    "branch",
    "-vv",
  ];

  const otherCheckout = {
    ...env,
    id: "env-2",
    projectId: "proj-2",
    path: "/other",
  };

  const chat = { OMNYO_PROJECT_ID: "proj-1", OMNYO_THREAD_ID: "thr-1" };

  const selectedApi = {
    ...api,
    "v1.projects.:id.$get": ({ param }: { param: { id: string } }) => ({
      id: param.id,
      sources:
        param.id === "proj-2" ? [{ hostId: "host-1", path: "/other" }] : [],
    }),
    "v1.environments.:id.$get": otherCheckout,
    "v1.terminals.$post": makeTerminalSession({ environmentId: "env-2" }),
  };

  it("uses the selected project's source when the current project has none on that machine", async () => {
    vi.spyOn(process.stdout, "write").mockReturnValue(true);

    const { spies } = await runCliCase({
      args: selectedArgs("env-2"),
      register,
      env: chat,
      api: selectedApi,
    });

    expect(spies["v1.environments.$get"]).not.toHaveBeenCalled();
    expect(spies["v1.environments.:id.$get"]).toHaveBeenCalledWith({
      param: { id: "env-2" },
    });
    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        target: { kind: "environment", environmentId: "env-2" },
        start: { mode: "argv", argv: ["git", "branch", "-vv"] },
      }),
    });
  });

  it.each([
    {
      problem: "implicit selection",
      command: args,
      routes: { ...api, "v1.environments.$get": [otherCheckout] },
    },
    { problem: "no project context", context: { OMNYO_THREAD_ID: "thr-1" } },
    { problem: "no chat context", context: { OMNYO_PROJECT_ID: "proj-1" } },
    {
      problem: "no target source",
      routes: {
        "v1.projects.:id.$get": ({ param }: { param: { id: string } }) => ({
          id: param.id,
          sources:
            param.id === "proj-1" ? api["v1.projects.:id.$get"].sources : [],
        }),
      },
    },
    { problem: "different environment", checkout: { id: "env-3" } },
    { problem: "different machine", checkout: { hostId: "host-2" } },
    { problem: "missing path", checkout: { path: null } },
    { problem: "not ready", checkout: { status: "creating" } },
  ])(
    "rejects cross-project execution with $problem",
    async ({ command, context, routes, checkout }) => {
      const create = vi.fn();
      await expect(
        runCliCase({
          args: command ?? selectedArgs("env-2"),
          register,
          env: context ?? chat,
          api: {
            ...selectedApi,
            ...routes,
            "v1.environments.:id.$get": { ...otherCheckout, ...checkout },
            "v1.terminals.$post": create,
          },
        }),
      ).rejects.toThrow("process.exit:1");
      expect(create).not.toHaveBeenCalled();
    },
  );

  it("streams each chunk once and preserves the command exit code", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const first = api["v1.terminals.:terminalId.output.$get"];

    const output = vi
      .fn()
      .mockResolvedValueOnce({ ...first, status: "running", exitCode: null })
      .mockResolvedValue({ ...first, exitCode: 7, chunks: [] });

    const previous = process.exitCode;

    try {
      await runCliCase({
        args: selectedArgs("env-1"),
        register,
        api: {
          ...api,
          "v1.environments.:id.$get": env,
          "v1.terminals.:terminalId.output.$get": output,
        },
      });
      expect(process.exitCode).toBe(7);
      expect(write).toHaveBeenCalledTimes(1);
      expect(output).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ sinceSeq: 1 }),
        }),
      );
    } finally {
      process.exitCode = previous;
    }
  });

  it.each([
    "disconnected",
    "away",
    "disabled",
    "missing source",
    "no checkout",
  ])("stops before dispatch for %s", async (problem) => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    const create = vi.fn();
    await expect(
      runCliCase({
        args,
        register,
        api: {
          ...api,
          "v1.hosts.$get": [
            makeHost({
              availability: problem === "away" ? "away" : "available",
              executionEnabled: problem !== "disabled",
              status: problem === "disconnected" ? "disconnected" : "connected",
            }),
          ],
          "v1.projects.:id.$get":
            problem === "missing source"
              ? { id: "proj-1", sources: [] }
              : api["v1.projects.:id.$get"],
          "v1.environments.$get": problem === "no checkout" ? [] : [env],
          "v1.terminals.$post": create,
        },
      }),
    ).rejects.toThrow("process.exit:1");
    expect(create).not.toHaveBeenCalled();
  });

  it("never guesses between worktrees", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    const create = vi.fn();
    await expect(
      runCliCase({
        args,
        register,
        api: {
          ...api,
          "v1.environments.$get": [
            env,
            { ...env, id: "env-2", path: "/other" },
          ],
          "v1.terminals.$post": create,
        },
      }),
    ).rejects.toThrow("process.exit:1");
    expect(create).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toContain(
      "env-2",
    );
  });
});

describe("omnyo terminal command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerTerminalCommands(program, () => "http://server");

  it("keeps authentication and the current caller on terminal attach", async () => {
    vi.stubEnv("OMNYO_THREAD_ID", " thr_agent ");
    vi.stubEnv("OMNYO_AUTOMATION_ID", "auto_nightly");
    vi.stubEnv("OMNYO_AUTOMATION_RUN_ID", "run_7");
    vi.stubEnv(
      "OMNYO_SERVER_HEADERS",
      JSON.stringify({
        authorization: "Bearer fixture",
        [INBOX_CALLER_THREAD_HEADER.toUpperCase()]: "thr_stale",
      }),
    );

    const connect = vi.fn(() => {
      throw new Error("Stopped before opening the socket");
    });

    const factory = vi
      .spyOn(nodeWebsocket, "createNodeWebsocketFactory")
      .mockReturnValueOnce(connect);

    await expect(
      runCommand(["terminal", "attach", "term-1"], register),
    ).rejects.toThrow("process.exit:1");
    expect(connect).toHaveBeenCalledWith("ws://server/ws/terminals/term-1");
    expect(factory).toHaveBeenCalledWith({
      headers: {
        authorization: "Bearer fixture",
        [INBOX_CALLER_THREAD_HEADER]: "thr_agent",
        [INBOX_CALLER_AUTOMATION_HEADER]: "auto_nightly",
        [INBOX_CALLER_AUTOMATION_RUN_HEADER]: "run_7",
      },
    });
  });

  it("does not document scope selectors on send", async () => {
    const sendHelp = await getHelpOutput(["terminal", "send"], register);

    expect(sendHelp).not.toContain("--thread");
    expect(sendHelp).not.toContain("<threadId>");
  });

  it.each([
    ["thread", ["--thread", "thr-1"], { threadId: "thr-1" }],
    ["environment", ["--environment", "env-1"], { environmentId: "env-1" }],
  ])("lists the %s scope", async (_label, scopeArgs, query) => {
    const { lines, spies } = await runCliCase({
      args: ["terminal", "list", ...scopeArgs],
      register,
      api: { "v1.terminals.$get": { sessions: [makeTerminalSession()] } },
    });

    expect(spies["v1.terminals.$get"]).toHaveBeenCalledWith({ query });
    expect(lines().join("\n")).toContain("Terminal 1");
  });

  it("resolves an explicit machine and cwd without a primary-host fallback", async () => {
    const { spies } = await runCliCase({
      args: ["terminal", "list", "--machine", "laptop", "--cwd", "/srv/app"],
      register,
      api: {
        "v1.hosts.$get": [makeHost()],
        "v1.terminals.$get": { sessions: [] },
      },
    });

    expect(spies["v1.hosts.$get"]).toHaveBeenCalledOnce();
    expect(spies["v1.terminals.$get"]).toHaveBeenCalledWith({
      query: { hostId: "host-1", cwd: "/srv/app" },
    });
  });

  it.each([
    ["thread", ["--thread", "thr-1"], { kind: "thread", threadId: "thr-1" }],
    [
      "environment",
      ["--environment", "env-1"],
      { kind: "environment", environmentId: "env-1" },
    ],
  ])(
    "creates a terminal in the %s scope",
    async (_label, scopeArgs, target) => {
      const { spies } = await runCliCase({
        args: ["terminal", "create", ...scopeArgs, "--command", "echo hi"],
        register,
        api: { "v1.terminals.$post": makeTerminalSession() },
      });

      expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
        json: {
          cols: 80,
          rows: 24,
          title: undefined,
          start: { mode: "command", command: "echo hi" },
          target,
        },
      });
    },
  );

  it.each([
    { status: "exited", exitCode: 7, flags: [], admission: undefined },
    {
      status: "starting",
      exitCode: null,
      flags: ["--admission", "exclusive", "--operation-id", operationId],
      admission: { mode: "exclusive", operationId },
    },
  ])(
    "returns an enabled chat's $status handle without arming a wake",
    async ({ status, exitCode, flags, admission }) => {
      const session = makeTerminalSession({
        threadId: "thr_self",
        status,
        exitCode,
      });

      const { json, spies } = await runCliCase({
        args: [
          "terminal",
          "create",
          "--thread",
          "thr_self",
          "--json",
          ...flags,
          "--",
          "build",
        ],
        register,
        env: { OMNYO_THREAD_ID: "thr_self" },
        api: {
          "v1.threads.:id.explicit-waits.$get": {
            version: 1,
            enabled: true,
            current: null,
          },
          "v1.terminals.$post": session,
          "v1.threads.:id.waits.$post": {},
        },
      });

      expect(spies["v1.threads.:id.explicit-waits.$get"]).toHaveBeenCalledWith({
        param: { id: "thr_self" },
      });
      expect(spies["v1.terminals.$post"]).toHaveBeenCalledOnce();
      expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
        json: expect.objectContaining({ admission, explicitWaitVersion: 1 }),
      });
      expect(spies["v1.threads.:id.waits.$post"]).not.toHaveBeenCalled();
      expect(json()).toEqual({
        ...session,
        handle: { kind: "terminal", id: session.id },
      });
    },
  );

  it.each([
    { parts: [], hint: "argv" },
    { parts: ["--command", "build"], hint: "argv" },
    { parts: ["--attach", "--", "build"], hint: "--attach" },
  ])(
    "rejects incompatible admission options before launch %#",
    async ({ parts, hint }) => {
      const create = vi.fn();
      await expect(
        runCliCase({
          args: [
            "terminal",
            "create",
            "--thread",
            "thr_self",
            "--admission",
            "exclusive",
            "--operation-id",
            operationId,
            ...parts,
          ],
          register,
          api: { "v1.terminals.$post": create },
        }),
      ).rejects.toThrow("process.exit:1");
      expect(create).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        hint,
      );
    },
  );

  it.each([
    {
      capability: { version: 1, enabled: true, current: null },
      args: ["--resume", "Review"],
      hint: "yieldUntil",
    },
    {
      capability: { version: 2, enabled: false, current: null },
      args: [],
      hint: "version 1",
    },
    { capability: { version: 1 }, args: [], hint: "version 1" },
    {
      capability: new Response("Not found", { status: 404 }),
      args: [],
      hint: "version 1",
    },
  ])(
    "rejects incompatible starts before launch %#",
    async ({ capability, args, hint }) => {
      vi.stubEnv("OMNYO_THREAD_ID", "thr_self");
      const start = vi.fn();
      stubServerApi({
        "v1.threads.:id.explicit-waits.$get": async () => capability,
        "v1.terminals.$post": start,
      });
      await expect(
        runCommand(
          [
            "terminal",
            "create",
            "--thread",
            "thr_self",
            "--command",
            "build",
            ...args,
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(start).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        hint,
      );
    },
  );

  it("keeps scheduled automation outside the agent protocol", async () => {
    const { json, spies } = await runCliCase({
      args: [
        "terminal",
        "create",
        "--thread",
        "thr_self",
        "--json",
        "--",
        "build",
      ],
      register,
      env: { OMNYO_THREAD_ID: "thr_self", OMNYO_AUTOMATION_ID: "auto_daily" },
      api: {
        "v1.threads.:id.explicit-waits.$get": {},
        "v1.terminals.$post": makeTerminalSession(),
      },
    });

    expect(spies["v1.threads.:id.explicit-waits.$get"]).not.toHaveBeenCalled();
    expect(json()).not.toHaveProperty("handle");
  });

  it("retains the single exit event on a legacy provider, even after a fast exit", async () => {
    const session = makeTerminalSession({
      id: "term_7j8z3w6xy5",
      threadId: "thr_self",
      status: "exited",
      exitCode: 7,
      closeReason: "process-exit",
    });

    const key = "terminal-exit:" + session.id;

    const wait = {
      id: "wait-1",
      key,
      generation: 1,
      kind: "event",
      status: "live",
      forText: "Command terminal " + session.id + " exits",
      marker: "[omnyo wait 11111111-2222-3333-4444-555555555555]",
      deadline: Date.now() + 10000,
      nextCheckAt: null,
      checkCount: 0,
      createdBy: "agent",
      ownerAccepted: false,
      conditions: [{ key, kind: "event", label: "exit", met: false }],
    };

    const result = await runCliCase({
      args: [
        "terminal",
        "create",
        "--thread",
        "thr_self",
        "--resume",
        "Check results",
        "--json",
        "--",
        "pnpm",
        "test",
      ],
      register,
      env: { OMNYO_THREAD_ID: "thr_self" },
      api: {
        "v1.threads.:id.explicit-waits.$get": {
          version: 1,
          enabled: false,
          current: null,
        },
        "v1.terminals.$post": session,
        "v1.threads.:id.waits.$post": { wait, existing: false },
      },
    });

    expect(result.spies["v1.terminals.$post"]).toHaveBeenCalledOnce();
    const post = result.spies["v1.threads.:id.waits.$post"];
    expect(post).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        param: { id: "thr_self" },
        json: expect.objectContaining({
          key,
          events: [key],
          check: null,
          resume: "Check results",
        }),
      }),
    );
    expect(result.json()).toMatchObject({
      session: { id: session.id, exitCode: 7 },
      wait: { key },
    });
  });

  it.each([
    { args: ["--thread", "thr_other", "--command", "echo hi"] },
    { args: ["--thread", "thr_self"] },
    { args: ["--thread", "thr_self", "--attach", "--command", "echo hi"] },
    { args: ["--environment", "env-1", "--command", "echo hi"] },
    { args: ["--thread", "thr_self", "--command", "echo hi", "--resume", " "] },
  ])(
    "rejects unsafe resume combinations before starting a command",
    async ({ args }) => {
      vi.stubEnv("OMNYO_THREAD_ID", "thr_self");
      const start = vi.fn();
      stubServerApi({ "v1.terminals.$post": start });
      await expect(
        runCommand(
          ["terminal", "create", "--resume", "Check", ...args],
          register,
        ),
      ).rejects.toThrow("process.exit");
      expect(start).not.toHaveBeenCalled();
    },
  );

  it("identifies the existing command if registration fails without starting it twice", async () => {
    vi.stubEnv("OMNYO_THREAD_ID", "thr_self");

    const start = vi.fn(async () =>
      makeTerminalSession({ id: "term_7j8z3w6xy5", threadId: "thr_self" }),
    );

    stubServerApi({
      "v1.terminals.$post": start,
      "v1.threads.:id.explicit-waits.$get": async () => ({
        version: 1,
        enabled: false,
        current: null,
      }),
      "v1.threads.:id.waits.$post": vi.fn(
        async () => new Response("unavailable", { status: 503 }),
      ),
    });
    await expect(
      runCommand(
        [
          "terminal",
          "create",
          "--thread",
          "thr_self",
          "--command",
          "echo hi",
          "--resume",
          "Check",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit");
    expect(start).toHaveBeenCalledOnce();
    expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
      "terminal-exit:term_7j8z3w6xy5",
    );
  });

  it("sends positional command arguments unquoted for the machine to quote", async () => {
    const { spies } = await runCliCase({
      args: [
        "terminal",
        "create",
        "--thread",
        "thr-1",
        "--",
        "C:\\Program Files\\tool.exe",
        "hello world",
        "it's",
      ],
      register,
      api: { "v1.terminals.$post": makeTerminalSession() },
    });

    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        start: {
          mode: "argv",
          argv: ["C:\\Program Files\\tool.exe", "hello world", "it's"],
        },
      }),
    });
  });

  it("keeps the explicit host, cwd and command when called from a chat", async () => {
    vi.stubEnv("OMNYO_THREAD_ID", "thr_build");
    const cwd = "/home/worker";

    const { spies } = await runCliCase({
      args: [
        "terminal",
        "create",
        "--host",
        "host-1",
        "--cwd",
        cwd,
        "--command",
        "id",
      ],
      register,
      api: {
        "v1.hosts.$get": [makeHost()],
        "v1.terminals.$post": makeTerminalSession({
          threadId: "thr_build",
          environmentId: null,
          initialCwd: cwd,
        }),
      },
    });

    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        start: { mode: "command", command: "id" },
        target: { kind: "host_path", hostId: "host-1", cwd },
      }),
    });
  });

  it("creates a machine terminal at host home with an explicit host ID", async () => {
    const { spies } = await runCliCase({
      args: ["terminal", "create", "--host", "host-1"],
      register,
      api: {
        "v1.hosts.$get": [makeHost()],
        "v1.terminals.$post": makeTerminalSession({
          threadId: null,
          environmentId: null,
          initialCwd: "/Users/test",
        }),
      },
    });

    expect(spies["v1.terminals.$post"]).toHaveBeenCalledWith({
      json: {
        cols: 80,
        rows: 24,
        title: undefined,
        start: { mode: "shell" },
        target: { kind: "host_path", hostId: "host-1", cwd: null },
      },
    });
  });

  it.each([
    [[], "Provide exactly one terminal scope"],
    [
      ["--thread", "thr-1", "--environment", "env-1"],
      "Provide exactly one terminal scope",
    ],
    [
      ["--thread", "thr-1", "--cwd", "/tmp"],
      "--cwd can only be used with --machine or --host",
    ],
    [
      ["--machine", "laptop", "--host", "host-1"],
      "Cannot combine --machine with --host",
    ],
  ])("rejects invalid scope selectors %#", async (scopeArgs, message) => {
    const list = vi.fn(async () => ({ sessions: [] }));
    stubServerApi({ "v1.terminals.$get": list });

    await expect(
      runCommand(["terminal", "list", ...scopeArgs], register),
    ).rejects.toThrow("process.exit:1");
    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      message,
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("rejects unknown selectors instead of accepting and ignoring them", async () => {
    const create = vi.fn(async () => makeTerminalSession());
    stubServerApi({ "v1.terminals.$post": create });

    await expect(
      runCommand(
        ["terminal", "create", "--thread", "thr-1", "--project", "proj-1"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(create).not.toHaveBeenCalled();
  });

  it("rejects a wrong machine name before any terminal request", async () => {
    const hosts = vi.fn(async () => [makeHost()]);
    const list = vi.fn(async () => ({ sessions: [] }));
    stubServerApi({
      "v1.hosts.$get": hosts,
      "v1.terminals.$get": list,
    });

    await expect(
      runCommand(["terminal", "list", "--machine", "wrong-host"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Machine 'wrong-host' was not found",
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("surfaces an offline selected machine without retrying another host", async () => {
    const hosts = vi.fn(async () => [makeHost()]);

    const create = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            code: "host_disconnected",
            message: "Selected host is offline",
          }),
          {
            status: 502,
            headers: { "content-type": "application/json" },
          },
        ),
    );

    stubServerApi({
      "v1.hosts.$get": hosts,
      "v1.terminals.$post": create,
    });

    await expect(
      runCommand(["terminal", "create", "--machine", "laptop"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Selected host is offline",
    );
    expect(create).toHaveBeenCalledOnce();
  });

  it("routes inspection and mutations by terminal ID only", async () => {
    const get = vi.fn(async () => makeTerminalSession());

    const rename = vi.fn(async () =>
      makeTerminalSession({ title: "Dev server" }),
    );

    const send = vi.fn(async () => makeTerminalSession({ lastUserInputAt: 2 }));

    const resize = vi.fn(async () =>
      makeTerminalSession({ cols: 120, rows: 40 }),
    );

    const close = vi.fn(async () =>
      makeTerminalSession({ status: "exited", closeReason: "user" }),
    );

    stubServerApi({
      "v1.terminals.:terminalId.$get": get,
      "v1.terminals.:terminalId.$patch": rename,
      "v1.terminals.:terminalId.input.$post": send,
      "v1.terminals.:terminalId.resize.$post": resize,
      "v1.terminals.:terminalId.close.$post": close,
    });

    await runCommand(["terminal", "show", "term-1", "--json"], register);
    await runCommand(["terminal", "rename", "term-1", "Dev server"], register);
    await runCommand(
      ["terminal", "send", "term-1", "--text", "echo hi", "--enter"],
      register,
    );
    await runCommand(
      ["terminal", "resize", "term-1", "--cols", "120", "--rows", "40"],
      register,
    );
    await runCommand(["terminal", "close", "term-1"], register);

    expect(get).toHaveBeenCalledWith({ param: { terminalId: "term-1" } });
    expect(rename).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { title: "Dev server" },
    });
    expect(send).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: {
        dataBase64: Buffer.from("echo hi\r", "utf8").toString("base64"),
      },
    });
    expect(resize).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { cols: 120, rows: 40 },
    });
    expect(close).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      json: { mode: "force", reason: "user" },
    });
  });

  it("preserves arbitrary stdin bytes and presses Enter with a carriage return", async () => {
    const input = Buffer.from([0xff, 0xfe, 0x00, 0x80]);

    const result = await resolveSendData(
      { enter: true, stdin: true },
      Readable.from([input]),
    );

    expect(result).toEqual(Buffer.concat([input, Buffer.from("\r")]));
  });

  it("splits large input into sequential requests at the wire byte limit", async () => {
    const send = vi.fn(
      async (_request: {
        json: { dataBase64: string };
        param: { terminalId: string };
      }) => makeTerminalSession(),
    );

    stubServerApi({ "v1.terminals.:terminalId.input.$post": send });
    const text = `${"a".repeat(TERMINAL_DATA_MAX_BYTES - 1)}🙂tail`;

    await runCommand(
      ["terminal", "send", "term-1", "--text", text, "--json"],
      register,
    );

    const sentBytes = Buffer.concat(
      send.mock.calls.map(([request]) =>
        Buffer.from(request.json.dataBase64, "base64"),
      ),
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(
      send.mock.calls.every(
        ([request]) =>
          Buffer.from(request.json.dataBase64, "base64").byteLength <=
          TERMINAL_DATA_MAX_BYTES,
      ),
    ).toBe(true);
    expect(sentBytes.toString("utf8")).toBe(text);
  });

  it("restarts by ID and prints the replacement session", async () => {
    const replacement = makeTerminalSession({ id: "term-new" });
    const restart = vi.fn(async () => replacement);
    stubServerApi({
      "v1.terminals.:terminalId.restart.$post": restart,
    });

    await runCommand(["terminal", "restart", "term-old", "--json"], register);

    expect(restart).toHaveBeenCalledWith({
      param: { terminalId: "term-old" },
      json: {},
    });
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log)).at(-1) ?? "{}"),
    ).toMatchObject({ id: "term-new" });
  });

  it("prints terminal output without a thread selector", async () => {
    const output = vi.fn(async () => ({
      chunks: [
        {
          seq: 0,
          dataBase64: Buffer.from("hello\n", "utf8").toString("base64"),
        },
      ],
      nextSeq: 1,
      truncated: false,
      status: "running",
      exitCode: null,
      closeReason: null,
    }));

    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    stubServerApi({ "v1.terminals.:terminalId.output.$get": output });

    await runCommand(["terminal", "output", "term-1"], register);

    expect(output).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      query: {},
    });
    expect(write).toHaveBeenCalledWith(Buffer.from("hello\n", "utf8"));
  });

  function outputResponse(args: {
    exitCode?: number | null;
    nextSeq: number;
    status?: string;
    text: string;
  }) {
    return {
      chunks:
        args.text.length === 0
          ? []
          : [
              {
                seq: args.nextSeq - 1,
                dataBase64: Buffer.from(args.text, "utf8").toString("base64"),
              },
            ],
      nextSeq: args.nextSeq,
      truncated: false,
      status: args.status ?? "running",
      exitCode: args.exitCode ?? null,
      closeReason: args.status === "exited" ? "process-exit" : null,
    };
  }

  it("reports a gap and a continuation cursor without rewriting terminal bytes", async () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    const output = vi.fn(async () => ({
      ...outputResponse({ nextSeq: 8, text: "failure\n" }),
      truncated: true,
    }));

    stubServerApi({ "v1.terminals.:terminalId.output.$get": output });
    await runCommand(
      [
        "terminal",
        "output",
        "term-1",
        "--cursor",
        "--since-seq",
        "2",
        "--tail-bytes",
        "8",
      ],
      register,
    );
    expect(output).toHaveBeenCalledWith({
      param: { terminalId: "term-1" },
      query: { sinceSeq: 2, tailBytes: 8 },
    });
    expect(write).toHaveBeenCalledWith(Buffer.from("failure\n"));
    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "Earlier output omitted",
    );
    expect(collectLogLines(vi.mocked(console.error)).at(-1)).toContain(
      "--since-seq 8",
    );
  });

  it("prints a finished terminal's output and says how it exited", async () => {
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    stubServerApi({
      "v1.terminals.:terminalId.output.$get": vi.fn(async () =>
        outputResponse({
          exitCode: 2,
          nextSeq: 1,
          status: "exited",
          text: "build failed\n",
        }),
      ),
    });

    await runCommand(
      ["terminal", "output", "term-1", "--thread", "thr-1"],
      register,
    );

    expect(write).toHaveBeenCalledWith(Buffer.from("build failed\n", "utf8"));
    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Terminal term-1 exited with code 2",
    ]);
  });

  it("accepts the scope flags of create and list on every terminal-id verb", async () => {
    stubServerApi({
      "v1.terminals.:terminalId.$get": vi.fn(async () => makeTerminalSession()),
      "v1.terminals.:terminalId.close.$post": vi.fn(async () =>
        makeTerminalSession({ status: "exited" }),
      ),
    });

    await runCommand(
      ["terminal", "show", "term-1", "--thread", "thr-1", "--json"],
      register,
    );
    await runCommand(
      ["terminal", "close", "term-1", "--machine", "laptop"],
      register,
    );

    const help = await getHelpOutput(["terminal", "output"], register);
    expect(help).not.toContain("--thread");
  });

  it("matches text that arrives split across two polls", async () => {
    const output = vi
      .fn()
      .mockResolvedValueOnce(outputResponse({ nextSeq: 4, text: "" }))
      .mockResolvedValueOnce(
        outputResponse({ nextSeq: 5, text: "Local: http://loc" }),
      )
      .mockResolvedValueOnce(
        outputResponse({ nextSeq: 6, text: "alhost:5173\n" }),
      );

    stubServerApi({ "v1.terminals.:terminalId.output.$get": output });

    await runCommand(
      [
        "terminal",
        "wait",
        "term-1",
        "--contains",
        "localhost:5173",
        "--poll-interval",
        "1ms",
        "--json",
      ],
      register,
    );

    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log)).at(-1) ?? "{}"),
    ).toEqual({
      exitCode: null,
      matched: "localhost:5173",
      nextSeq: 6,
      terminalId: "term-1",
    });
    expect(output.mock.calls[1]?.[0]).toMatchObject({ query: { sinceSeq: 4 } });
  });

  it.each(["--contains", "--regex"])(
    "matches styled text with %s across output polls",
    async (flag) => {
      const output = vi
        .fn()
        .mockResolvedValueOnce(
          outputResponse({ nextSeq: 1, text: "\u001b[1mLocal\u001b[2" }),
        )
        .mockResolvedValue(
          outputResponse({
            nextSeq: 2,
            text: "2m: http://localhost:5173/\r\n",
          }),
        );

      stubServerApi({ "v1.terminals.:terminalId.output.$get": output });

      await runCommand(
        [
          "terminal",
          "wait",
          "term-1",
          "--from-start",
          flag,
          "Local:",
          "--poll-interval",
          "1ms",
          "--timeout",
          "100ms",
        ],
        register,
      );

      expect(collectLogLines(vi.mocked(console.log))).toEqual([
        "Terminal term-1 matched Local:",
      ]);
    },
  );

  it("finds a marker that is followed by more output than the retained window", async () => {
    const output = vi.fn().mockResolvedValueOnce(
      outputResponse({
        nextSeq: 1,
        text: `READY\n${"x".repeat(300_000)}`,
      }),
    );

    stubServerApi({ "v1.terminals.:terminalId.output.$get": output });

    await runCommand(
      ["terminal", "wait", "term-1", "--from-start", "--contains", "READY"],
      register,
    );

    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "Terminal term-1 matched READY",
    ]);
  });

  it("stops waiting when the terminal exits first and shows its last output", async () => {
    const output = vi
      .fn()
      .mockResolvedValueOnce(outputResponse({ nextSeq: 0, text: "" }))
      .mockResolvedValueOnce(
        outputResponse({
          exitCode: 1,
          nextSeq: 1,
          status: "exited",
          text: "Error: port 5173 is already in use\n",
        }),
      );

    stubServerApi({ "v1.terminals.:terminalId.output.$get": output });

    await expect(
      runCommand(
        [
          "terminal",
          "wait",
          "term-1",
          "--contains",
          "Local:",
          "--timeout",
          "5m",
          "--poll-interval",
          "1ms",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:124");

    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Error: Terminal term-1 exited with code 1 before the requested output matched",
      "Last output:\nError: port 5173 is already in use",
    ]);
    expect(output).toHaveBeenCalledTimes(2);
  });

  it("refuses to wait for new output from a terminal that already exited", async () => {
    stubServerApi({
      "v1.terminals.:terminalId.output.$get": vi.fn(async () =>
        outputResponse({ exitCode: 0, nextSeq: 9, status: "exited", text: "" }),
      ),
    });

    await expect(
      runCommand(["terminal", "wait", "term-1", "--regex", "done"], register),
    ).rejects.toThrow("process.exit:124");

    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Error: Terminal term-1 exited with code 0 before this wait started, so no new output will arrive.",
      "Match its existing output with --from-start, or read it with `omnyo terminal output term-1`.",
    ]);
  });

  it("reports the exit code when waiting for exit", async () => {
    stubServerApi({
      "v1.terminals.:terminalId.$get": vi.fn(async () =>
        makeTerminalSession({ status: "exited", exitCode: 3 }),
      ),
    });

    await runCommand(["terminal", "wait", "term-1", "--exit"], register);

    expect(collectLogLines(vi.mocked(console.log))).toEqual([
      "Terminal term-1 exited with code 3",
    ]);
  });

  it("points a timed-out wait at the original terminal's status and output", async () => {
    stubServerApi({
      "v1.terminals.:terminalId.output.$get": vi.fn(async () =>
        outputResponse({ nextSeq: 1, text: "" }),
      ),
    });

    await expect(
      runCommand(
        [
          "terminal",
          "wait",
          "term-42",
          "--from-start",
          "--contains",
          "READY",
          "--timeout",
          "1ms",
          "--poll-interval",
          "2ms",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:124");

    expect(collectLogLines(vi.mocked(console.error)).join("\n")).toContain(
      "omnyo terminal output term-42 --json",
    );
  });

  it("rejects a wait timeout it cannot read instead of truncating it", async () => {
    await expect(
      runCommand(
        ["terminal", "wait", "term-1", "--exit", "--timeout", "4hours"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error))[0]).toBe(
      "Error: Invalid --timeout value '4hours'. Expected a number of seconds or a duration with a unit (500ms, 90s, 5m, 2h).",
    );
  });

  it("fills in this thread when terminal list has no scope", async () => {
    vi.stubEnv("OMNYO_THREAD_ID", "thr_current");

    await expect(
      runCommand(["terminal", "list", "--json"], register),
    ).rejects.toThrow("process.exit:1");

    expect(collectLogLines(vi.mocked(console.error))).toEqual([
      "Error: Provide exactly one terminal scope: --thread, --environment, or --machine/--host.",
      "For this thread's terminals add --thread thr_current.",
    ]);
    expect(
      JSON.parse(collectLogPayloads(vi.mocked(console.log)).at(-1) ?? "{}"),
    ).toEqual({
      ok: false,
      error: {
        code: "missing_required",
        message:
          "Provide exactly one terminal scope: --thread, --environment, or --machine/--host.",
        hint: "For this thread's terminals add --thread thr_current.",
      },
    });
  });

  it("keeps stdout empty for a failure that was not asked for as JSON", async () => {
    await expect(runCommand(["terminal", "list"], register)).rejects.toThrow(
      "process.exit:1",
    );
    expect(collectLogPayloads(vi.mocked(console.log))).toEqual([]);
  });
});
