import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import plugin from "./server";

const source = {
  kind: "thread-storage",
  threadId: "thread-editor-test",
  environmentId: "environment-editor-test",
  projectId: null,
};

const storageRootPath = "/remote-storage/thread-editor-test";

const hostId = "remote-editor-host";

async function setup() {
  const storageLocation = vi.fn(() => ({ hostId, storageRootPath }));

  const read = vi.fn(() => ({
    content: "saved text",
    contentEncoding: "utf8",
    sizeBytes: 10,
    sha256: "original",
  }));

  const listPaths = vi.fn(() => ({
    paths: [{ path: "notes/document.txt", kind: "file" }],
    truncated: false,
  }));

  const write = vi.fn(() => ({ outcome: "written", sha256: "updated" }));

  const environmentsGet = vi.fn(() => ({
    id: "environment-editor-test",
    hostId,
    path: "/workspace/project",
  }));

  const { api, harness } = createFakePluginHost({
    pluginId: "monaco-editor",
    sdk: {
      system: { config: () => ({ dataDir: "/server-data" }) },
      threads: { storageLocation },
      environments: { get: environmentsGet },
      files: { read, listPaths, write },
    },
  });

  await plugin(api);

  return { harness, storageLocation, environmentsGet, read, listPaths, write };
}

describe("thread storage host routing", () => {
  it("reads from the thread's storage host and root", async () => {
    const { harness, read, storageLocation } = await setup();

    const result = await harness.callRpc("read", {
      source,
      path: "notes/document.txt",
    });

    expect(read).toHaveBeenCalledWith({
      hostId,
      rootPath: storageRootPath,
      path: `${storageRootPath}/notes/document.txt`,
    });
    expect(storageLocation).toHaveBeenCalledWith({ threadId: source.threadId });
    expect(result).toMatchObject({
      kind: "text",
      content: "saved text",
      absolutePath: `${storageRootPath}/notes/document.txt`,
      relativePath: "notes/document.txt",
    });
  });

  it("lists the thread's storage host and root", async () => {
    const { harness, listPaths } = await setup();
    const result = await harness.callRpc("tree", { source });
    expect(listPaths).toHaveBeenCalledWith({
      hostId,
      path: storageRootPath,
      includeFiles: true,
      includeDirectories: true,
      includeHidden: true,
      limit: 10_000,
    });
    expect(result).toEqual({
      root: storageRootPath,
      entries: [{ path: "notes/document.txt", kind: "file" }],
      truncated: false,
    });
  });

  it("saves to the thread's storage host with the expected version", async () => {
    const { harness, write } = await setup();

    const result = await harness.callRpc("write", {
      source,
      path: "notes/document.txt",
      content: "edited text",
      expectedSha256: "original",
    });

    expect(write).toHaveBeenCalledWith({
      hostId,
      rootPath: storageRootPath,
      path: `${storageRootPath}/notes/document.txt`,
      content: "edited text",
      contentEncoding: "utf8",
      expectedSha256: "original",
    });
    expect(result).toEqual({ outcome: "written", sha256: "updated" });
  });
});

describe("caller authorization and host containment", () => {
  const hostSource = {
    kind: "host" as const,
    threadId: null,
    environmentId: "environment-editor-test",
    projectId: null,
  };

  it("rejects plugin callers across RPC methods", async () => {
    const { harness, read, write, listPaths } = await setup();

    const rogue = {
      experimental_caller: {
        kind: "plugin",
        pluginId: "other-plugin",
      } as const,
    };

    await expect(harness.callRpc("assets", null, rogue)).rejects.toThrow(
      /not authorized/,
    );
    await expect(
      harness.callRpc("read", { source, path: "notes/document.txt" }, rogue),
    ).rejects.toThrow(/not authorized/);
    await expect(harness.callRpc("tree", { source }, rogue)).rejects.toThrow(
      /not authorized/,
    );
    await expect(
      harness.callRpc(
        "write",
        {
          source,
          path: "notes/document.txt",
          content: "bad",
          expectedSha256: "original",
        },
        rogue,
      ),
    ).rejects.toThrow(/not authorized/);

    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(listPaths).not.toHaveBeenCalled();
  });

  it("pins host source reads and writes to the environment root and requires expectedSha256 on host writes", async () => {
    const { harness, read, write } = await setup();

    await expect(
      harness.callRpc("read", {
        source: hostSource,
        path: "/etc/passwd",
      }),
    ).rejects.toThrow(/within the environment root/);
    await expect(
      harness.callRpc("read", {
        source: hostSource,
        path: "/workspace/project/../secret.txt",
      }),
    ).rejects.toThrow(/canonical absolute path/);
    await expect(
      harness.callRpc("read", {
        source: hostSource,
        path: "relative.txt",
      }),
    ).rejects.toThrow(/canonical absolute path/);
    await expect(
      harness.callRpc("write", {
        source: hostSource,
        path: "/workspace/project/src/index.ts",
        content: "x",
        expectedSha256: null,
      }),
    ).rejects.toThrow(/expectedSha256/);

    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();

    await harness.callRpc("read", {
      source: hostSource,
      path: "/workspace/project/src/index.ts",
    });
    expect(read).toHaveBeenCalledWith({
      hostId,
      rootPath: "/workspace/project",
      path: "/workspace/project/src/index.ts",
    });

    await harness.callRpc("write", {
      source: hostSource,
      path: "/workspace/project/src/index.ts",
      content: "updated",
      expectedSha256: "original",
    });
    expect(write).toHaveBeenCalledWith({
      hostId,
      rootPath: "/workspace/project",
      path: "/workspace/project/src/index.ts",
      content: "updated",
      contentEncoding: "utf8",
      expectedSha256: "original",
    });
  });
});
