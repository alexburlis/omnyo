import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  readlineMocks,
  resolveLocalHostIdMock,
  runCliCase,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { makeHost } from "../helpers/command-output-fixtures.js";
import { registerProjectCommands } from "../../commands/project.js";

const remoteHost = makeHost({
  id: "host-remote",
  name: "builder",
  lastSeenAt: 1,
  updatedAt: 1,
});

describe("omnyo project command output", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerProjectCommands(program, () => "http://server");

  it("prints prepared command state without requesting a complete discovery", async () => {
    const snapshot = { state: "preparing", commands: [] };

    const { json, spies, errors } = await runCliCase({
      args: [
        "project",
        "commands",
        "project-1",
        "--provider",
        "pi",
        "--environment",
        "environment-1",
        "--snapshot",
        "--json",
      ],
      register,
      api: { "v1.projects.:id.command-catalog.$get": snapshot },
    });

    expect(spies["v1.projects.:id.command-catalog.$get"]).toHaveBeenCalledWith({
      param: { id: "project-1" },
      query: { provider: "pi", environmentId: "environment-1" },
    });
    expect(json()).toEqual(snapshot);
    expect(errors()).toEqual([]);
  });

  it("lists recently used repos on the local machine and notes a partial scan", async () => {
    const { lines, spies } = await runCliCase({
      args: ["project", "discover"],
      register,
      hostId: "host-local",
      api: {
        "v1.hosts.:id.discovered-repos.$get": {
          repos: [
            {
              path: "/home/user/code/app",
              name: "app",
              lastActivityAt: "2026-10-06T10:00:00.000Z",
              originUrl: "git@github.com:example/app.git",
              projectId: "proj_app",
            },
            {
              path: "/home/user/code/fresh",
              name: "fresh",
              lastActivityAt: "2026-10-01T10:00:00.000Z",
              originUrl: null,
              projectId: null,
            },
          ],
          truncated: true,
        },
      },
    });

    expect(spies["v1.hosts.:id.discovered-repos.$get"]).toHaveBeenCalledWith({
      param: { id: "host-local" },
    });
    expect(lines().join("\n")).toMatch(
      /app\s+\/home\/user\/code\/app\s+2026-10-06\s+proj_app/u,
    );
    expect(lines().join("\n")).toMatch(
      /fresh\s+\/home\/user\/code\/fresh\s+2026-10-01\s+-/u,
    );
    expect(lines().at(-1)).toBe(
      "The scan ran out of time, so the list may be partial.",
    );
  });

  it("says so when no recently used repos are found", async () => {
    const { lines } = await runCliCase({
      args: ["project", "discover"],
      register,
      hostId: "host-local",
      api: {
        "v1.hosts.:id.discovered-repos.$get": { repos: [], truncated: false },
      },
    });

    expect(lines()).toEqual(["No recently used git repositories found"]);
  });

  it("retains explicit source-project attachments for another project's thread", async () => {
    const { json, spies, errors } = await runCliCase({
      args: [
        "project",
        "attachment",
        "retain",
        "image-project",
        "owner-thread",
        "result.png",
        "before.png",
        "--json",
      ],
      register,
      api: { "v1.projects.:id.attachments.retain.$post": { ok: true } },
    });

    expect(
      spies["v1.projects.:id.attachments.retain.$post"],
    ).toHaveBeenCalledWith({
      param: { id: "image-project" },
      json: { threadId: "owner-thread", paths: ["result.png", "before.png"] },
    });
    expect(json()).toEqual({
      ok: true,
      projectId: "image-project",
      threadId: "owner-thread",
      paths: ["result.png", "before.png"],
    });
    expect(errors()).toEqual([]);
  });

  it("uploads binary bytes read on a remote CLI machine with explicit metadata", async () => {
    const clientDir = await mkdtemp(join(tmpdir(), "omnyo-cli-attachment-"));

    try {
      const clientPath = join(clientDir, "payload.bin");
      const bytes = new Uint8Array([0, 255, 1, 128, 42]);
      await writeFile(clientPath, bytes);
      let request: Request | undefined;
      vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
        request = new Request(input, init);

        return new Response(
          JSON.stringify({
            type: "localFile",
            path: "payload-uploaded.bin",
            name: "renamed.bin",
            mimeType: "application/x-omnyo-test",
            sizeBytes: bytes.byteLength,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      });

      const { json } = await runCliCase({
        args: [
          "project",
          "attachment",
          "upload",
          "proj-remote",
          "--client-file",
          clientPath,
          "--filename",
          "renamed.bin",
          "--mime-type",
          "application/x-omnyo-test",
          "--json",
        ],
        register,
      });

      expect(request?.url).toBe(
        "http://server/api/v1/projects/proj-remote/attachments",
      );
      const form = await request?.formData();
      const file = form?.get("file");
      expect(file).toBeInstanceOf(File);

      if (!(file instanceof File)) {
        throw new Error("Expected multipart attachment file");
      }

      expect(file.name).toBe("renamed.bin");
      expect(file.type).toBe("application/x-omnyo-test");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
      expect(json()).toEqual({
        type: "localFile",
        path: "payload-uploaded.bin",
        name: "renamed.bin",
        mimeType: "application/x-omnyo-test",
        sizeBytes: bytes.byteLength,
      });
    } finally {
      await rm(clientDir, { force: true, recursive: true });
    }
  });

  it("downloads attachment bytes to an explicit client-local path", async () => {
    const clientDir = await mkdtemp(join(tmpdir(), "omnyo-cli-attachment-"));

    try {
      const outputPath = join(clientDir, "downloaded.bin");
      const bytes = new Uint8Array([3, 2, 1, 0, 255]);

      const { json, spies } = await runCliCase({
        args: [
          "project",
          "attachment",
          "download",
          "proj-remote",
          "stored.bin",
          "--client-file",
          outputPath,
          "--json",
        ],
        register,
        api: {
          "v1.projects.:id.attachments.content.$get": () =>
            new Response(bytes, {
              headers: { "content-type": "application/octet-stream" },
            }),
        },
      });

      expect(
        spies["v1.projects.:id.attachments.content.$get"],
      ).toHaveBeenCalledWith({
        param: { id: "proj-remote" },
        query: { path: "stored.bin" },
      });
      expect(new Uint8Array(await readFile(outputPath))).toEqual(bytes);
      expect(json()).toEqual({
        attachmentPath: "stored.bin",
        clientFile: outputPath,
        mimeType: "application/octet-stream",
        sizeBytes: bytes.byteLength,
      });
    } finally {
      await rm(clientDir, { force: true, recursive: true });
    }
  });

  it("prints the server attachment limit envelope without rewriting it", async () => {
    const clientDir = await mkdtemp(join(tmpdir(), "omnyo-cli-attachment-"));

    try {
      const clientPath = join(clientDir, "huge.png");
      await writeFile(clientPath, new Uint8Array([1]));
      vi.mocked(globalThis.fetch).mockResolvedValue(
        new Response(
          JSON.stringify({
            code: "invalid_request",
            message: "huge.png is 36MB, over the 35MB attachment limit",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      );

      await expect(
        runCommand(
          [
            "project",
            "attachment",
            "upload",
            "proj-remote",
            "--client-file",
            clientPath,
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(console.error).toHaveBeenCalledWith(
        "Error: HTTP 400: huge.png is 36MB, over the 35MB attachment limit",
      );
    } finally {
      await rm(clientDir, { force: true, recursive: true });
    }
  });

  it("omnyo project list --json prints raw projects", async () => {
    const projects = [
      { id: "proj-1", name: "Alpha", createdAt: 1, updatedAt: 2 },
    ];

    const { json, spies, errors } = await runCliCase({
      args: ["project", "list", "--json"],
      register,
      api: { "v1.projects.$get": projects },
    });

    expect(json()).toEqual(projects);
    expect(spies["v1.projects.$get"]).toHaveBeenCalledWith({ query: {} });
    expect(errors()).toEqual([]);
  });

  it("omnyo project list can include the personal project", async () => {
    const projects = [{ id: "proj_personal", name: "Personal" }];

    const { json, spies, errors } = await runCliCase({
      args: ["project", "list", "--include-personal", "--json"],
      register,
      api: { "v1.projects.$get": projects },
    });

    expect(spies["v1.projects.$get"]).toHaveBeenCalledWith({
      query: { includePersonal: "true" },
    });
    expect(json()).toEqual(projects);
    expect(errors()).toEqual([]);
  });

  it("omnyo project branches waits for remote refs implicitly", async () => {
    const branches = { branches: ["main"], remoteBranches: ["origin/main"] };

    const { json, spies, errors } = await runCliCase({
      args: ["project", "branches", "proj-1", "--host", "host-1", "--json"],
      register,
      api: { "v1.projects.:id.branches.$get": branches },
    });

    expect(spies["v1.projects.:id.branches.$get"]).toHaveBeenCalledWith({
      param: { id: "proj-1" },
      query: { hostId: "host-1" },
    });
    expect(json()).toEqual(branches);
    expect(errors()).toEqual([]);
  });

  it("omnyo project list renders the shared borderless table", async () => {
    const { payloads } = await runCliCase({
      args: ["project", "list"],
      register,
      api: {
        "v1.projects.$get": [
          {
            id: "proj-1",
            name: "Alpha",
            sources: [
              {
                hostId: "host-test-001",
                type: "local_path",
                path: "/tmp/alpha",
              },
            ],
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      },
    });

    expect(payloads()).toEqual([
      "",
      "ID      Name   Path\n------  -----  ----------\nproj-1  Alpha  /tmp/alpha",
      "",
    ]);
  });

  it("omnyo project files resolves a machine name and prints JSON", async () => {
    const { json, spies, errors } = await runCliCase({
      args: ["project", "files", "proj-1", "--machine", "builder", "--json"],
      register,
      api: {
        "v1.hosts.$get": [remoteHost],
        "v1.projects.:id.files.$get": {
          files: [{ name: "remote.txt", path: "remote.txt" }],
          truncated: false,
        },
      },
    });

    expect(spies["v1.projects.:id.files.$get"]).toHaveBeenCalledWith({
      param: { id: "proj-1" },
      query: { hostId: "host-remote" },
    });
    expect(json()).toEqual({
      files: [{ name: "remote.txt", path: "remote.txt" }],
      truncated: false,
    });
    expect(errors()).toEqual([]);
  });

  it("omnyo project content routes by environment and prints the portable DTO as JSON", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("environment text", {
        headers: { "content-type": "text/plain" },
      }),
    );

    const { json } = await runCliCase({
      args: [
        "project",
        "content",
        "proj-1",
        "README.md",
        "--environment",
        "env-remote",
        "--json",
      ],
      register,
    });

    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toMatch(
      /\/api\/v1\/environments\/env-remote\/files\/README\.md$/u,
    );
    expect(json()).toEqual({
      content: "environment text",
      contentEncoding: "utf8",
      mimeType: "text/plain",
      sizeBytes: 16,
    });
  });

  it("omnyo project discovery rejects simultaneous machine and environment selectors", async () => {
    await expect(
      runCommand(
        [
          "project",
          "paths",
          "proj-1",
          "--machine",
          "builder",
          "--environment",
          "env-remote",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(
      "Error: Cannot combine --machine or --host with --environment; the environment already selects its machine.",
    );
  });

  it("omnyo project create --json prints the created project", async () => {
    const created = {
      id: "proj-created",
      name: "Alpha",
      createdAt: 1,
      updatedAt: 2,
    };

    const { json, spies, errors } = await runCliCase({
      args: [
        "project",
        "create",
        "--name",
        "Alpha",
        "--root",
        "/tmp/alpha",
        "--json",
      ],
      register,
      api: { "v1.projects.$post": created },
    });

    expect(resolveLocalHostIdMock).toHaveBeenCalledTimes(1);
    expect(spies["v1.projects.$post"]).toHaveBeenCalledWith({
      json: {
        name: "Alpha",
        source: {
          hostId: "host-test-001",
          path: "/tmp/alpha",
          type: "local_path",
        },
      },
    });
    expect(json()).toEqual(created);
    expect(errors()).toEqual([]);
  });

  it.each([
    ["machine name", "--machine", "builder"],
    ["host alias", "--host", "host-remote"],
  ])(
    "omnyo project create binds a local path through an explicit %s",
    async (_selectorKind, selectorFlag, selector) => {
      const { spies } = await runCliCase({
        args: [
          "project",
          "create",
          "--name",
          "Remote Alpha",
          "--root",
          "/srv/alpha",
          selectorFlag,
          selector,
          "--json",
        ],
        register,
        api: {
          "v1.hosts.$get": [remoteHost],
          "v1.projects.$post": {
            id: "proj-created",
            name: "Remote Alpha",
            createdAt: 1,
            updatedAt: 2,
          },
        },
      });

      expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
      expect(spies["v1.projects.$post"]).toHaveBeenCalledWith({
        json: {
          name: "Remote Alpha",
          source: {
            hostId: "host-remote",
            path: "/srv/alpha",
            type: "local_path",
          },
        },
      });
    },
  );

  it("omnyo project create rejects simultaneous machine and host selectors", async () => {
    await expect(
      runCommand(
        [
          "project",
          "create",
          "--name",
          "Alpha",
          "--root",
          "/tmp/alpha",
          "--machine",
          "builder",
          "--host",
          "host-remote",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(
      "Error: Cannot combine --machine with --host.",
    );
    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
  });

  it("project creation and source add reject a disconnected machine", async () => {
    stubServerApi({
      "v1.hosts.$get": vi.fn(async () => [
        { ...remoteHost, status: "disconnected" },
      ]),
    });

    await expect(
      runCommand(
        [
          "project",
          "create",
          "--name",
          "Alpha",
          "--root",
          "/srv/alpha",
          "--machine",
          "builder",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenLastCalledWith(
      "Error: Machine 'builder' is disconnected.",
    );

    vi.mocked(console.error).mockClear();
    await expect(
      runCommand(
        [
          "project",
          "source",
          "add",
          "proj-1",
          "--path",
          "/srv/alpha",
          "--machine",
          "builder",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenLastCalledWith(
      "Error: Machine 'builder' is disconnected.",
    );
  });

  it("omnyo project source add targets an unambiguous machine name", async () => {
    const { spies } = await runCliCase({
      args: [
        "project",
        "source",
        "add",
        "proj-1",
        "--machine",
        "builder",
        "--path",
        "/srv/alpha",
      ],
      register,
      api: {
        "v1.hosts.$get": [remoteHost],
        "v1.projects.:id.sources.$post": {
          id: "source-remote",
          projectId: "proj-1",
          hostId: "host-remote",
          type: "local_path",
          path: "/srv/alpha",
          isDefault: false,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    });

    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
    expect(spies["v1.projects.:id.sources.$post"]).toHaveBeenCalledWith({
      param: { id: "proj-1" },
      json: { hostId: "host-remote", path: "/srv/alpha", type: "local_path" },
    });
  });

  it("inspects one machine without adding a source and confirms adoption separately", async () => {
    const decision = {
      hostId: "host-remote",
      path: "/srv/alpha",
      state: "adopt",
      decisionId: "preview",
      branch: "main",
      commit: "a1b2c3d",
      staged: 1,
      unstaged: 0,
      untracked: 2,
    };

    const options = [
      "proj-1",
      "--machine",
      "builder",
      "--target-path",
      "/srv/alpha",
      "--json",
    ];

    const inspection = await runCliCase({
      args: ["project", "source", "inspect", ...options],
      register,
      api: {
        "v1.hosts.$get": [remoteHost],
        "v1.projects.:id.sources.inspect-checkout.$post": decision,
      },
    });

    expect(inspection.json()).toEqual(decision);
    const source = { id: "source", path: decision.path };

    const adoption = await runCliCase({
      args: [
        "project",
        "source",
        "adopt",
        ...options,
        "--decision",
        "preview",
        "--allow-changes",
      ],
      register,
      api: {
        "v1.hosts.$get": [remoteHost],
        "v1.projects.:id.sources.adopt-checkout.$post": source,
      },
    });

    expect(
      adoption.spies["v1.projects.:id.sources.adopt-checkout.$post"],
    ).toHaveBeenCalledWith({
      param: { id: "proj-1" },
      json: {
        hostId: "host-remote",
        targetPath: "/srv/alpha",
        decisionId: "preview",
        allowChanges: true,
      },
    });
  });

  it("omnyo project source add supports clone options through the --host alias", async () => {
    const { spies } = await runCliCase({
      args: [
        "project",
        "source",
        "add",
        "proj-1",
        "--host",
        "host-remote",
        "--clone",
        "--remote-url",
        "git@example.test:alpha.git",
        "--target-path",
        "/srv/clones/alpha",
      ],
      register,
      api: {
        "v1.hosts.$get": [remoteHost],
        "v1.projects.:id.sources.$post": {
          id: "source-clone",
          projectId: "proj-1",
          hostId: "host-remote",
          type: "local_path",
          path: "/srv/clones/alpha",
          isDefault: false,
          createdAt: 1,
          updatedAt: 1,
        },
      },
    });

    expect(spies["v1.projects.:id.sources.$post"]).toHaveBeenCalledWith({
      param: { id: "proj-1" },
      json: {
        hostId: "host-remote",
        remoteUrl: "git@example.test:alpha.git",
        targetPath: "/srv/clones/alpha",
        type: "clone",
      },
    });
  });

  it("omnyo project source add rejects clone-only options without --clone", async () => {
    await expect(
      runCommand(
        [
          "project",
          "source",
          "add",
          "proj-1",
          "--remote-url",
          "git@example.test:alpha.git",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");
    expect(console.error).toHaveBeenCalledWith(
      "Error: --remote-url and --target-path require --clone.",
    );
    expect(resolveLocalHostIdMock).not.toHaveBeenCalled();
  });

  it("omnyo project source update patches the existing source type", async () => {
    const source = {
      createdAt: 1,
      hostId: "host-test-001",
      id: "source-1",
      isDefault: true,
      path: "/tmp/alpha",
      projectId: "proj-1",
      type: "local_path",
      updatedAt: 2,
    };

    const { lines, spies } = await runCliCase({
      args: [
        "project",
        "source",
        "update",
        "proj-1",
        "source-1",
        "--path",
        "/tmp/renamed",
      ],
      register,
      api: {
        "v1.projects.:id.$get": {
          createdAt: 1,
          id: "proj-1",
          name: "Alpha",
          sources: [source],
          updatedAt: 2,
        },
        "v1.projects.:id.sources.:sourceId.$patch": {
          ...source,
          path: "/tmp/renamed",
          updatedAt: 3,
        },
      },
    });

    expect(lines()).toContain("Project source updated: source-1");
    expect(lines()).toContain("source-1  local_path  /tmp/renamed [default]");
    expect(
      spies["v1.projects.:id.sources.:sourceId.$patch"],
    ).toHaveBeenCalledTimes(1);
    expect(
      spies["v1.projects.:id.sources.:sourceId.$patch"],
    ).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        json: { path: "/tmp/renamed", type: "local_path" },
        param: { id: "proj-1", sourceId: "source-1" },
      }),
    );
  });

  it("omnyo project source delete deletes without prompting when --yes is passed", async () => {
    const { lines, spies } = await runCliCase({
      args: ["project", "source", "delete", "proj-1", "source-1", "--yes"],
      register,
      api: { "v1.projects.:id.sources.:sourceId.$delete": { ok: true } },
    });

    expect(lines()).toContain("Project source source-1 deleted");
    expect(readlineMocks.question).not.toHaveBeenCalled();
    expect(
      spies["v1.projects.:id.sources.:sourceId.$delete"],
    ).toHaveBeenCalledTimes(1);
    expect(
      spies["v1.projects.:id.sources.:sourceId.$delete"],
    ).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        param: { id: "proj-1", sourceId: "source-1" },
      }),
    );
  });
});
