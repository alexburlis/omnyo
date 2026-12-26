import {
  createThreadRequestSchema,
  submitRequestSchema,
} from "@omnyo/server-contract";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as domain from "@omnyo/domain";
import {
  setupCommandOutputTestEnvironment,
  getHelpOutput,
  resolveLocalHostIdMock,
  runCliCase,
  runCommand,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import * as fixtures from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

describe("omnyo thread spawn command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  const defaultThread = (
    id: string,
    overrides: Partial<domain.Thread> = {},
  ): domain.Thread =>
    fixtures.makeThread({
      id,
      projectId: "proj-1",
      providerId: "codex",
      status: "starting",
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    });

  const remoteHosts = () => [
    fixtures.makeHost({
      id: "host-remote",
      name: "builder",
      lastSeenAt: 1,
      updatedAt: 1,
    }),
  ];

  async function spawnCase(options: {
    args: string[];
    env?: Record<string, string | undefined>;
    hosts?: boolean;
    thread?: domain.Thread;
  }) {
    const result = await runCliCase({
      args: ["thread", "spawn", "--project", "proj-1", ...options.args],
      register,
      env: options.env,
      api: {
        ...(options.hosts ? { "v1.hosts.$get": remoteHosts } : {}),
        "v1.threads.$post": options.thread ?? defaultThread("thread-1"),
      },
    });

    return { ...result, post: result.spies["v1.threads.$post"] };
  }

  function captureCommanderErrors() {
    return vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  }

  it.each([
    [
      "00000000-0000-4000-8000-000000000001",
      { kind: "profile", profileId: "00000000-0000-4000-8000-000000000001" },
      "claude-code",
    ],
    ["unprofiled", { kind: "unprofiled" }, undefined],
  ])(
    "passes explicit Claude selection %s without changing another provider default",
    async (flag, selection, providerId) => {
      const { spies } = await runCliCase({
        args: [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "hello",
          "--claude-profile",
          flag,
          "--json",
        ],
        register,
        api: {
          "v1.threads.$post": async ({ json }: { json: unknown }) => {
            const request = createThreadRequestSchema.parse(json);
            expect(request.claudeProfile).toEqual(selection);
            expect(request.providerId).toBe(providerId);

            return defaultThread("profile-thread", {
              providerId: request.providerId ?? "codex",
            });
          },
        },
      });

      expect(spies["v1.threads.$post"]).toHaveBeenCalledOnce();
    },
  );

  it("rejects explicitly empty lifecycle ownership instead of creating an independent thread", async () => {
    const post = vi.fn(async ({ json }: { json: unknown }) => {
      createThreadRequestSchema.parse(json);

      return defaultThread("unexpected-independent-thread");
    });

    stubServerApi({ "v1.threads.$post": post });
    await expect(
      runCommand(
        [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "hello",
          "--lifecycle-owner-thread",
          "",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({ lifecycleOwnerThreadId: "" }),
    });
  });

  it("omnyo thread spawn --prompt-file sends shell-active text untouched", async () => {
    const dir = await mkdtemp(join(tmpdir(), "omnyo-spawn-prompt-"));
    const path = join(dir, "prompt.md");
    const prompt = 'Fix `apps/cli` and run $(pnpm test) before "done"';
    await writeFile(path, `${prompt}\n`);

    const post = vi.fn(async ({ json }: { json: unknown }) => {
      createThreadRequestSchema.parse(json);

      return defaultThread("thread-from-file");
    });

    stubServerApi({ "v1.threads.$post": post });

    try {
      await runCommand(
        ["thread", "create", "--project", "proj-1", "--prompt-file", path],
        register,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        input: [{ type: "text", text: prompt, mentions: [] }],
      }),
    });
  });

  it("creates a chat through the receipt route when given a submission ID and never through the create route", async () => {
    const { spies } = await runCliCase({
      args: [
        "thread",
        "spawn",
        "--project",
        "proj-1",
        "--prompt",
        "Start once",
        "--submission-id",
        "sub_0123456789abcdef0123456789abcdef",
      ],
      register,
      api: {
        "v1.submissions.$post": async ({ json }: { json: unknown }) => {
          submitRequestSchema.parse(json);

          return {
            version: 1,
            submissionId: "sub_0123456789abcdef0123456789abcdef",
            storeId: "store-cli",
            action: "new-thread",
            threadId: "thread-from-submission",
            queuedMessageId: "qtm_1",
            acceptedAt: 1,
            replayed: false,
          };
        },
        "v1.submissions.contract.$get": {
          version: 1,
          storeId: "store-cli",
        },
        "v1.threads.$post": defaultThread("unused"),
        "v1.threads.:id.$get": defaultThread("thread-from-submission"),
      },
    });

    expect(spies["v1.threads.$post"]).not.toHaveBeenCalled();
    expect(spies["v1.submissions.$post"]).toHaveBeenCalledWith({
      json: expect.objectContaining({
        submissionId: "sub_0123456789abcdef0123456789abcdef",
        storeId: "store-cli",
        action: {
          kind: "new-thread",
          thread: expect.objectContaining({
            input: [{ type: "text", text: "Start once", mentions: [] }],
            origin: "cli",
            projectId: "proj-1",
          }),
        },
        attachments: [],
      }),
    });
  });

  it("omnyo thread spawn refuses a prompt given both inline and as a file", async () => {
    const post = vi.fn();
    stubServerApi({ "v1.threads.$post": post });

    await expect(
      runCommand(
        [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "inline",
          "--prompt-file",
          "/nonexistent/prompt.md",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error).mock.calls[0]?.[0]).toBe(
      "Error: Provide only one of --prompt <prompt> or --prompt-file.",
    );
    expect(post).not.toHaveBeenCalled();
  });

  it("omnyo thread spawn passes explicit lifecycle ownership independently of parent selection", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      args: [
        "--prompt",
        "hello",
        "--lifecycle-owner-thread",
        "owner-other-project",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        lifecycleOwnerThreadId: "owner-other-project",
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: { type: "project-default" },
      },
    });
    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
  });

  it("omnyo thread spawn links a handoff to its source thread", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_THREAD_ID: "thread-source" },
      thread: defaultThread("thread-handoff"),
      args: [
        "--prompt",
        "Continue from @thread:thread-source",
        "--origin-kind",
        "handoff",
        "--source-thread",
        "thread-source",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        originKind: "handoff",
        sourceThreadId: "thread-source",
      }),
    });
    expect(post).not.toHaveBeenCalledWith({
      json: expect.objectContaining({ parentThreadId: expect.anything() }),
    });
  });

  it("omnyo thread spawn rejects an unknown origin kind", async () => {
    const post = vi.fn();
    stubServerApi({ "v1.threads.$post": post });

    await expect(
      runCommand(
        [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "hello",
          "--origin-kind",
          "clone",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(vi.mocked(console.error).mock.calls[0]?.[0]).toBe(
      "Error: --origin-kind must be fork or handoff.",
    );
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    ["image", "localImage", "screenshot.png", "image/png", false],
    ["file", "localFile", "report.pdf", "application/pdf", false],
    ["file", "localFile", "report with spaces.pdf", "application/pdf", true],
  ] as const)(
    "omnyo thread spawn uploads client %s paths before creating the thread",
    async (flag, type, filename, mimeType, fileUrl) => {
      const clientDir = await mkdtemp(
        join(tmpdir(), "omnyo-cli-thread-image-"),
      );

      try {
        const attachmentPath = join(clientDir, filename);
        const uploadedPath = "uploaded-" + filename;
        const bytes = new Uint8Array([137, 80, 78, 71]);
        await writeFile(attachmentPath, bytes);

        vi.mocked(globalThis.fetch).mockResolvedValue(
          new Response(
            JSON.stringify({
              type,
              path: uploadedPath,
              name: filename,
              mimeType,
              sizeBytes: bytes.byteLength,
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );

        const { post } = await spawnCase({
          thread: defaultThread("thread-attachments"),
          args: [
            "--prompt",
            "review these",
            "--file",
            "existing-report.pdf",
            "--" + flag,
            fileUrl ? pathToFileURL(attachmentPath).href : attachmentPath,
          ],
        });

        expect(globalThis.fetch).toHaveBeenCalledWith(
          "http://server/api/v1/projects/proj-1/attachments",
          expect.objectContaining({
            body: expect.any(FormData),
            method: "POST",
          }),
        );
        const uploadBody = vi.mocked(globalThis.fetch).mock.calls[0]?.[1]?.body;
        expect(uploadBody).toBeInstanceOf(FormData);

        if (!(uploadBody instanceof FormData))
          throw new Error("Missing upload body");
        const uploadedFile = uploadBody.get("file");
        expect(uploadedFile).toBeInstanceOf(File);

        if (!(uploadedFile instanceof File))
          throw new Error("Missing uploaded file");
        expect(uploadedFile.name).toBe(filename);
        expect(uploadedFile.type).toBe(mimeType);
        expect(new Uint8Array(await uploadedFile.arrayBuffer())).toEqual(bytes);
        expect(post).toHaveBeenCalledWith({
          json: expect.objectContaining({
            input: [
              { type: "text", text: "review these", mentions: [] },
              { type: "localFile", path: "existing-report.pdf" },
              { type, path: uploadedPath },
            ],
          }),
        });
      } finally {
        await rm(clientDir, { force: true, recursive: true });
      }
    },
  );

  it.each(["missing", "directory", "upload"] as const)(
    "does not create a thread when its local file fails: %s",
    async (failure) => {
      const clientDir = await mkdtemp(join(tmpdir(), "omnyo-cli-thread-file-"));

      try {
        const filePath =
          failure === "directory" ? clientDir : join(clientDir, "report.pdf");

        if (failure === "upload") await writeFile(filePath, "report");
        const post = vi.fn(async () => ({ ok: true }));
        stubServerApi({ "v1.threads.$post": post });
        vi.mocked(globalThis.fetch).mockResolvedValue(
          new Response(JSON.stringify({ error: "Upload rejected" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );

        await expect(
          runCommand(
            [
              "thread",
              "spawn",
              "--project",
              "proj-1",
              "--prompt",
              "review",
              "--file",
              filePath,
            ],
            register,
          ),
        ).rejects.toThrow("process.exit:1");

        expect(post).not.toHaveBeenCalled();

        if (failure !== "upload")
          expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(console.error).toHaveBeenCalled();
      } finally {
        await rm(clientDir, { force: true, recursive: true });
      }
    },
  );

  it("omnyo thread spawn --plan opens the thread with the composer's /plan command mention", async () => {
    const { post } = await spawnCase({
      thread: defaultThread("thread-plan", { providerId: "claude-code" }),
      args: ["--prompt", "add a README", "--plan"],
    });

    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        input: [
          {
            type: "text",
            text: "/plan add a README",
            mentions: [
              expect.objectContaining({
                start: 0,
                end: 5,
                resource: expect.objectContaining({
                  kind: "command",
                  trigger: "/",
                  name: "plan",
                }),
              }),
            ],
          },
        ],
      }),
    });
  });

  it("omnyo thread spawn ignores OMNYO_PROJECT_ID when --project is omitted", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-env");
    const post = vi.fn();
    const stderrWrite = captureCommanderErrors();
    stubServerApi({ "v1.threads.$post": post });

    await expect(
      runCommand(["thread", "spawn", "--prompt", "hello"], register),
    ).rejects.toThrow("process.exit:1");

    expect(stderrWrite).toHaveBeenCalledWith(
      expect.stringContaining(
        "error: required option '--project <id>' not specified",
      ),
    );
    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("omnyo thread spawn lets the server resolve defaults for the personal project", async () => {
    const { lines, spies } = await runCliCase({
      args: [
        "thread",
        "spawn",
        "--project",
        domain.PERSONAL_PROJECT_ID,
        "--prompt",
        "hello",
      ],
      register,
      api: {
        "v1.threads.$post": defaultThread("thread-personal", {
          projectId: domain.PERSONAL_PROJECT_ID,
        }),
      },
    });

    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
    expect(spies["v1.threads.$post"]).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: domain.PERSONAL_PROJECT_ID,
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: { type: "project-default" },
      },
    });
    expect(lines()).toContain("  Project:  -");
  });

  it("omnyo thread spawn forwards explicit execution overrides", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread: defaultThread("thread-overrides"),
      args: [
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
        "--reasoning-level",
        "high",
        "--service-tier",
        "fast",
        "--permission-mode",
        "auto",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "high",
        permissionMode: "auto",
        serviceTier: "fast",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: { type: "project-default" },
      },
    });
  });

  it("omnyo thread spawn forwards hidden visibility", async () => {
    const { lines, post, errors } = await spawnCase({
      thread: defaultThread("thread-hidden", { visibility: "hidden" }),
      args: ["--prompt", "background work", "--visibility", "hidden"],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({ visibility: "hidden" }),
    });
    expect(lines()).toContain("  Visibility: hidden");
  });

  it("omnyo thread spawn combines sections and pinning for hidden workers", async () => {
    const { post, errors } = await spawnCase({
      thread: defaultThread("thread-hidden-section", {
        sectionId: "sec_work",
        visibility: "hidden",
      }),
      args: [
        "--prompt",
        "background work",
        "--visibility",
        "hidden",
        "--pinned",
        "--section",
        "sec_work",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        sectionId: "sec_work",
        pinned: true,
        visibility: "hidden",
      }),
    });
  });

  it("omnyo thread spawn help does not point at omnyo curl", async () => {
    const helpOutput = await getHelpOutput(["thread", "spawn"], register);
    expect(helpOutput).not.toContain("omnyo curl");
  });

  it("omnyo thread spawn reports invalid permission mode choices", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");

    await expect(
      runCommand(
        [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "hello",
          "--permission-mode",
          "unsafe",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(console.error).toHaveBeenCalledWith(
      "Error: Invalid permission mode 'unsafe'. Expected accept-edits, auto, or full.",
    );
  });

  it("omnyo thread spawn normalizes deprecated workspace-write to accept-edits", async () => {
    const { post, errors } = await spawnCase({
      thread: defaultThread("thread-legacy-permission"),
      args: ["--prompt", "hello", "--permission-mode", "workspace-write"],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({ permissionMode: "accept-edits" }),
    });
  });

  it("omnyo thread spawn --json prints the raw thread", async () => {
    const thread = defaultThread("thread-json-spawn");

    const { json, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread,
      args: [
        "--json",
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);
    expect(json()).toEqual(thread);
  });

  it("omnyo thread spawn prefixes model-catalog failures with context", async () => {
    vi.stubEnv("OMNYO_PROJECT_ID", "proj-1");
    stubServerApi({
      "v1.threads.$post": async () => {
        throw new Error(
          "HTTP 503: Unable to load codex models to resolve the default",
        );
      },
    });

    await expect(
      runCommand(
        ["thread", "spawn", "--project", "proj-1", "--prompt", "hello"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(vi.mocked(console.error).mock.calls.flat()).toContain(
      "Error: Failed to create thread: HTTP 503: Unable to load codex models to resolve the default",
    );
  });

  it("omnyo thread spawn with --parent-thread forwards parent thread id", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread: defaultThread("thread-2", { parentThreadId: "thread-parent" }),
      args: [
        "--parent-thread",
        "thread-parent",
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "hello", mentions: [] }],
        parentThreadId: "thread-parent",
        environment: { type: "project-default" },
      },
    });
  });

  it("omnyo thread spawn defaults the parent thread id from OMNYO_THREAD_ID", async () => {
    const { post, errors } = await spawnCase({
      env: {
        OMNYO_PROJECT_ID: "proj-1",
        OMNYO_THREAD_ID: "thread-context-parent",
      },
      thread: defaultThread("thread-2", {
        parentThreadId: "thread-context-parent",
      }),
      args: ["--prompt", "hello", "--provider", "codex", "--model", "gpt-5"],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        parentThreadId: "thread-context-parent",
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: { type: "project-default" },
      },
    });
  });

  it("does not promise a completion notification for a fork under its source chat", async () => {
    const { lines, errors } = await spawnCase({
      env: { OMNYO_THREAD_ID: "thread-source" },
      thread: defaultThread("thread-fork", { parentThreadId: "thread-source" }),
      args: [
        "--prompt",
        "Try another approach",
        "--origin-kind",
        "fork",
        "--source-thread",
        "thread-source",
      ],
    });

    expect(errors()).toEqual([]);
    expect(lines()).toContain("Thread spawned: thread-fork");
    expect(lines()).not.toContain(
      "You will be notified when this thread is done.",
    );
  });

  it("omnyo thread spawn with --parent-self forwards OMNYO_THREAD_ID as parent thread id", async () => {
    const { lines, post, errors } = await spawnCase({
      env: {
        OMNYO_PROJECT_ID: "proj-1",
        OMNYO_THREAD_ID: "thread-context-parent",
      },
      thread: defaultThread("thread-2", {
        parentThreadId: "thread-context-parent",
      }),
      args: [
        "--parent-self",
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);

    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        parentThreadId: "thread-context-parent",
      }),
    });
    expect(lines()).toContain("You will be notified when this thread is done.");
  });

  it.each([
    [
      "rejects --parent-self without OMNYO_THREAD_ID",
      {},
      ["--parent-self", "--provider", "codex", "--model", "gpt-5"],
      "Error: --parent-self requires OMNYO_THREAD_ID to be set.",
    ],
    [
      "rejects combining --parent-thread and --parent-self",
      { OMNYO_THREAD_ID: "thread-context-parent" },
      [
        "--parent-thread",
        "thread-parent",
        "--parent-self",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
      "Error: Cannot combine --parent-thread with --parent-self.",
    ],
    [
      "rejects invalid parent-thread values",
      {},
      [
        "--parent-thread",
        "thread/invalid",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
      'Error: Invalid ID from --parent-thread: "thread/invalid". IDs must contain only letters, digits, hyphens, and underscores.',
    ],
    [
      "rejects invalid non-path --environment IDs",
      { OMNYO_PROJECT_ID: "proj-1" },
      ["--environment", "env:bad", "--provider", "codex", "--model", "gpt-5"],
      'Error: Invalid ID from --environment flag: "env:bad". IDs must contain only letters, digits, hyphens, and underscores.',
    ],
    [
      "rejects selecting a machine for a reused environment",
      {},
      ["--machine", "builder", "--environment", "env-existing"],
      "Error: Cannot combine --machine or --host with an existing environment ID; that environment already selects its machine.",
    ],
  ])("omnyo thread spawn %s", async (_label, env, extraArgs, error) => {
    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value);
    }

    const post = vi.fn(async () => defaultThread("unused"));
    stubServerApi({ "v1.threads.$post": post });

    await expect(
      runCommand(
        [
          "thread",
          "spawn",
          "--project",
          "proj-1",
          "--prompt",
          "hello",
          ...extraArgs,
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(console.error).toHaveBeenCalledWith(error);
    expect(post).not.toHaveBeenCalled();
  });

  it("omnyo thread spawn forwards a valid --environment ID", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread: defaultThread("thread-env-1", {
        environmentId: "env-worktree-001",
      }),
      args: [
        "--environment",
        "env-worktree-001",
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: { type: "reuse", environmentId: "env-worktree-001" },
      },
    });
  });

  it("omnyo thread spawn forwards an absolute --environment path as an unmanaged workspace", async () => {
    const workspacePath = "/Users/michael/Projects/omnyo";

    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread: defaultThread("thread-env-path-1", {
        environmentId: "env-unmanaged-001",
      }),
      args: [
        "--environment",
        workspacePath,
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);
    expect(resolveLocalHostIdMock).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: {
          type: "host",
          hostId: "host-test-001",
          workspace: { type: "unmanaged", path: workspacePath },
        },
      },
    });
  });

  it("omnyo thread spawn forwards --new-environment", async () => {
    const { post, errors } = await spawnCase({
      env: { OMNYO_PROJECT_ID: "proj-1" },
      thread: defaultThread("thread-env-1", {
        environmentId: "env-worktree-001",
      }),
      args: [
        "--new-environment",
        "worktree",
        "--prompt",
        "hello",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: {
        origin: "cli",
        startedOnBehalfOf: null,
        originKind: null,
        projectId: "proj-1",
        providerId: "codex",
        model: "gpt-5",
        input: [{ type: "text", text: "hello", mentions: [] }],
        environment: {
          type: "host",
          hostId: "host-test-001",
          machineChoice: "default",
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "default" },
          },
        },
      },
    });
  });

  it("omnyo thread spawn targets an unambiguous machine name", async () => {
    const { post, errors } = await spawnCase({
      hosts: true,
      thread: defaultThread("thread-machine"),
      args: ["--machine", "builder", "--prompt", "hello"],
    });

    expect(errors()).toEqual([]);
    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        environment: {
          type: "host",
          hostId: "host-remote",
          workspace: { type: "unmanaged", path: null },
        },
      }),
    });
  });

  it("omnyo thread spawn combines --host with an unmanaged path", async () => {
    const { post, errors } = await spawnCase({
      hosts: true,
      thread: defaultThread("thread-machine-path"),
      args: [
        "--host",
        "host-remote",
        "--environment",
        "/srv/alpha",
        "--prompt",
        "hello",
      ],
    });

    expect(errors()).toEqual([]);
    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        environment: {
          type: "host",
          hostId: "host-remote",
          workspace: { type: "unmanaged", path: "/srv/alpha" },
        },
      }),
    });
  });

  it("omnyo thread spawn launches an explicitly based worktree on the selected machine", async () => {
    const { post, errors } = await spawnCase({
      hosts: true,
      thread: defaultThread("thread-machine-worktree"),
      args: [
        "--machine",
        "builder",
        "--new-environment",
        "worktree",
        "--base-branch",
        "origin/main",
        "--title",
        "Update editor",
        "--prompt",
        "hello",
      ],
    });

    expect(errors()).toEqual([]);

    expect(post).toHaveBeenCalledWith({
      json: expect.objectContaining({
        title: "Update editor",
        environment: {
          type: "host",
          hostId: "host-remote",
          machineChoice: "explicit",
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "named", name: "origin/main" },
          },
        },
      }),
    });
  });

  describe("--environment-provider", () => {
    const baseProvider = {
      description: "Prepare a workspace for this thread.",
      icon: "Folder",
      machineAvailability: {},
      availability: null,
      requires: {
        projectCheckout: false,
        gitCheckout: false,
        gitRemote: false,
        projectless: false,
      },
    };

    const providers = [
      {
        ...baseProvider,
        id: "git-worktree",
        displayName: "Worktree",
        pluginId: "environment-git-worktree",
        acceptsEmptyInputs: false,
        requires: {
          ...baseProvider.requires,
          projectCheckout: true,
          gitCheckout: true,
        },
        inputs: {
          type: "object",
          properties: { branch: { type: "object" } },
          required: ["branch"],
        },
      },
      {
        ...baseProvider,
        id: "plain",
        displayName: "Plain",
        pluginId: "plain",
        acceptsEmptyInputs: true,
        inputs: null,
      },
      {
        ...baseProvider,
        id: "optional",
        displayName: "Optional inputs",
        pluginId: "optional",
        acceptsEmptyInputs: true,
        inputs: {
          type: "object",
          properties: { region: { type: "string" } },
        },
      },
    ];

    function stubProviders(post: Parameters<typeof stubServerApi>[0][string]) {
      stubServerApi({
        "v1.threads.$post": post,
        "v1.system.environment-providers.$get": vi.fn(async () => ({
          providers,
        })),
      });
    }

    it.each([
      [
        "sends parsed --environment-inputs with the default machine for a host provider",
        [
          "--environment-provider",
          "git-worktree",
          "--environment-inputs",
          '{"branch":{"kind":"named","name":"release"}}',
        ],
        "git-worktree",
        { branch: { kind: "named", name: "release" } },
      ],
      [
        "sends null inputs with the default machine for a provider without inputs",
        ["--environment-provider", "plain"],
        "plain",
        null,
      ],
      [
        "sends empty inputs when the server says the schema accepts them",
        ["--environment-provider", "optional"],
        "optional",
        {},
      ],
    ] as const)(
      "%s",
      async (_label, extraArgs, environmentProviderId, inputs) => {
        const { spies } = await runCliCase({
          args: [
            "thread",
            "spawn",
            "--project",
            "proj-1",
            "--prompt",
            "hello",
            ...extraArgs,
          ],
          register,
          api: {
            "v1.threads.$post": defaultThread("thread-provider"),
            "v1.system.environment-providers.$get": { providers },
          },
        });

        expect(spies["v1.threads.$post"]).toHaveBeenCalledWith({
          json: expect.objectContaining({
            environment: {
              type: "provider",
              environmentProviderId,
              machine: { type: "existing", hostId: "host-test-001" },
              machineChoice: "default",
              inputs,
            },
          }),
        });
      },
    );

    it.each<[label: string, args: string[], error: string]>([
      [
        "a provider with inputs and none given",
        ["--environment-provider", "git-worktree"],
        "Error: The 'git-worktree' environment provider needs --environment-inputs <json>; `omnyo environment providers --json` shows its schema.",
      ],
      [
        "inputs given to a provider without any",
        ["--environment-provider", "plain", "--environment-inputs", "{}"],
        "Error: The 'plain' environment provider takes no --environment-inputs.",
      ],
      [
        "--base-branch with a provider",
        ["--environment-provider", "git-worktree", "--base-branch", "main"],
        "Error: --base-branch requires --new-environment worktree; an --environment-provider takes its branch through --environment-inputs.",
      ],
      [
        "inputs that are not JSON",
        [
          "--environment-provider",
          "git-worktree",
          "--environment-inputs",
          "{nope",
        ],
        "Error: --environment-inputs must be valid JSON.",
      ],
      [
        "inputs without a provider",
        ["--environment-inputs", "{}"],
        "Error: --environment-inputs requires --environment-provider <id>.",
      ],
    ])("refuses %s", async (_label, args, error) => {
      const post = vi.fn();
      stubProviders(post);

      await expect(
        runCommand(
          [
            "thread",
            "spawn",
            "--project",
            "proj-1",
            "--prompt",
            "hello",
            ...args,
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");

      expect(console.error).toHaveBeenCalledWith(error);
      expect(post).not.toHaveBeenCalled();
    });
  });
});
