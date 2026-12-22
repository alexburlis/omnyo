import path from "node:path";
import { describe, expect, it } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import plugin, {
  INLINE_VIS_AGENT_INSTRUCTIONS,
  INLINE_VIS_VALIDATE_TOOL,
  MAX_PREVIEW_BYTES,
  requireRelativePreviewFile,
  resolveContainedPreviewPath,
} from "./server";

const ROOT = "/workspace/project";

const HOST_ID = "host_1";

function threadWithEnv(overrides?: { path?: string | null; hostId?: string }) {
  return {
    id: "thr_1",
    environment: {
      id: "env_1",
      hostId: overrides?.hostId ?? HOST_ID,
      path: overrides && "path" in overrides ? overrides.path : ROOT,
    },
  };
}

async function load(sdk: {
  threads?: {
    get?: (args: unknown) => unknown;
    storageLocation?: (args: unknown) => unknown;
  };
  environments?: { get: (args: unknown) => unknown };
  files?: { read: (args: unknown) => unknown };
}) {
  const host = createFakePluginHost({
    pluginId: "inline-vis",
    sdk,
  });

  await plugin(host.api);

  return host;
}

describe("requireRelativePreviewFile", () => {
  it.each([
    "C:\\outside.html",
    "C:outside.html",
    "\\outside.html",
    "\\\\server\\share\\outside.html",
  ])("rejects Windows non-relative path %s", (file) => {
    expect(() => requireRelativePreviewFile(file)).toThrow(/source-relative/);
  });

  it("accepts nested preview paths", () => {
    expect(requireRelativePreviewFile("demo.html")).toBe("demo.html");
    expect(requireRelativePreviewFile("charts/out.HTML")).toBe(
      "charts/out.HTML",
    );
    expect(requireRelativePreviewFile("notes.md")).toBe("notes.md");
    expect(requireRelativePreviewFile("docs/summary.MARKDOWN")).toBe(
      "docs/summary.MARKDOWN",
    );
  });

  it("rejects absolute, traversal, and unsupported paths", () => {
    expect(() => requireRelativePreviewFile("/etc/passwd.html")).toThrow(
      /source-relative/,
    );
    expect(() => requireRelativePreviewFile("../secret.html")).toThrow(
      /traversal|escape/,
    );
    expect(() => requireRelativePreviewFile("..\\secret.html")).toThrow();
    expect(() => requireRelativePreviewFile("charts/../secret.html")).toThrow(
      /traversal/,
    );
    expect(() => requireRelativePreviewFile("demo.txt")).toThrow(/\.html/);
    expect(() => requireRelativePreviewFile("notes.mdx")).toThrow(/\.md/);
    expect(() => requireRelativePreviewFile("")).toThrow(/non-empty/);
  });
});

describe("resolveContainedPreviewPath", () => {
  it.each([
    [
      "C:\\Users\\pc\\workspace",
      "charts/demo.html",
      "C:\\Users\\pc\\workspace\\charts\\demo.html",
    ],
    ["D:/workspace", "charts\\demo.html", "D:\\workspace\\charts\\demo.html"],
    [
      "\\\\server\\share\\workspace",
      "charts/demo.html",
      "\\\\server\\share\\workspace\\charts\\demo.html",
    ],
  ])("resolves %s using target path rules", (root, file, expected) => {
    expect(resolveContainedPreviewPath(root, file)).toBe(expected);
  });

  it.each([
    "../outside.html",
    "..\\outside.html",
    "D:\\outside.html",
    "\\outside.html",
  ])("rejects Windows escape %s", (file) => {
    expect(() => resolveContainedPreviewPath("C:\\workspace", file)).toThrow(
      /escape/,
    );
  });

  it("resolves under the root", () => {
    expect(resolveContainedPreviewPath(ROOT, "demo.html")).toBe(
      path.resolve(ROOT, "demo.html"),
    );
  });

  it("rejects resolved paths outside the root", () => {
    expect(() =>
      resolveContainedPreviewPath(ROOT, path.join("..", "outside.html")),
    ).toThrow(/escape/);
  });
});

describe("preparePreview rpc", () => {
  it.each(["workspace", "thread-storage"])(
    "reads Windows %s previews with normalized asset URLs",
    async (source) => {
      const root = "C:\\Users\\pc\\preview";

      const { harness } = await load({
        threads: {
          get: () => threadWithEnv({ path: root }),
          storageLocation: () => ({ hostId: HOST_ID, storageRootPath: root }),
        },
        files: {
          read: (args) => {
            expect(args).toEqual({
              path: "C:\\Users\\pc\\preview\\player\\listen.html",
              rootPath: root,
              hostId: HOST_ID,
            });

            return {
              content: '<script src="sounds.js"></script>',
              contentEncoding: "utf8",
              sizeBytes: 33,
            };
          },
        },
      });

      await expect(
        harness.callRpc("preparePreview", {
          threadId: "thr_1",
          file: "player\\listen.html",
          source,
          embedAssets: false,
        }),
      ).resolves.toMatchObject({
        kind: "html",
        file: "player/listen.html",
        url:
          source === "workspace"
            ? "/api/v1/environments/env_1/files/player/listen.html"
            : "/api/v1/threads/thr_1/thread-storage/files/player/listen.html",
      });
    },
  );

  it("returns Markdown content for a workspace document", async () => {
    const { harness } = await load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: (args) => {
          expect(args).toEqual({
            path: path.resolve(ROOT, "notes.md"),
            rootPath: ROOT,
            hostId: HOST_ID,
          });

          return {
            content: "# Notes\n\nReady for review.",
            contentEncoding: "utf8",
            sizeBytes: 26,
            sha256: "abc",
          };
        },
      },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "notes.md",
      }),
    ).resolves.toEqual({
      kind: "markdown",
      file: "notes.md",
      source: "workspace",
      target: { kind: "workspace", environmentId: "env_1", path: "notes.md" },
      rootPath: ROOT,
      content: "# Notes\n\nReady for review.",
    });
  });

  it("returns Markdown content for a thread-storage document", async () => {
    const storageRootPath = "/thread-storage/thr_1";

    const { harness } = await load({
      threads: {
        storageLocation: () => ({ hostId: HOST_ID, storageRootPath }),
      },
      files: {
        read: (args) => {
          expect(args).toEqual({
            path: path.resolve(storageRootPath, "reports/summary.markdown"),
            rootPath: storageRootPath,
            hostId: HOST_ID,
          });

          return {
            content: "# Report",
            contentEncoding: "utf8",
            sizeBytes: 8,
            sha256: "abc",
          };
        },
      },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "reports/summary.markdown",
        source: "thread-storage",
      }),
    ).resolves.toEqual({
      kind: "markdown",
      file: "reports/summary.markdown",
      source: "thread-storage",
      target: {
        kind: "thread-storage",
        threadId: "thr_1",
        path: "reports/summary.markdown",
      },
      rootPath: storageRootPath,
      content: "# Report",
    });
    expect(harness.sdk.callsTo("threads.get")).toHaveLength(0);
  });

  it("rejects unknown input fields immediately", async () => {
    const { harness } = await load({
      threads: { get: () => threadWithEnv() },
      files: { read: () => ({ content: "", contentEncoding: "utf8" }) },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "demo.html",
        extra: true,
      }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      issues: expect.any(Array),
    });
  });

  it("rejects an unknown source during input validation", async () => {
    const { harness } = await load({
      threads: { get: () => threadWithEnv() },
      files: { read: () => ({ content: "", contentEncoding: "utf8" }) },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "demo.html",
        source: "project",
      }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      issues: expect.any(Array),
    });
    expect(harness.sdk.calls).toHaveLength(0);
  });

  it("rejects missing fields and non-object input", async () => {
    const { harness } = await load({
      threads: { get: () => threadWithEnv() },
      files: { read: () => ({ content: "", contentEncoding: "utf8" }) },
    });

    await expect(harness.callRpc("preparePreview", null)).rejects.toMatchObject(
      {
        code: "invalid_input",
        issues: expect.any(Array),
      },
    );
    await expect(
      harness.callRpc("preparePreview", { threadId: "thr_1" }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      issues: expect.any(Array),
    });
    await expect(
      harness.callRpc("preparePreview", { file: "demo.html" }),
    ).rejects.toMatchObject({
      code: "invalid_input",
      issues: expect.any(Array),
    });
  });

  it("requires a live environment path and hostId", async () => {
    const { harness } = await load({
      threads: {
        get: () => threadWithEnv({ path: null }),
      },
      files: { read: () => ({ content: "<p>x</p>", contentEncoding: "utf8" }) },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "demo.html",
      }),
    ).rejects.toThrow(/no workspace path/);
  });

  it("reads through api.sdk.files with hostId + rootPath confinement and returns the page with its content hash", async () => {
    const { harness } = await load({
      threads: {
        get: (args) => {
          expect(args).toEqual({
            threadId: "thr_1",
            include: "environment",
          });

          return threadWithEnv();
        },
      },
      files: {
        read: (args) => {
          expect(args).toEqual({
            path: path.resolve(ROOT, "charts/demo.html"),
            rootPath: ROOT,
            hostId: HOST_ID,
          });

          return {
            content: "<html><body>ok</body></html>",
            contentEncoding: "utf8",
            sizeBytes: 32,
            sha256: "abc",
          };
        },
      },
    });

    const result = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      file: "charts/demo.html",
      source: "workspace",
    });

    expect(result).toEqual({
      kind: "html",
      file: "charts/demo.html",
      source: "workspace",
      target: {
        kind: "workspace",
        environmentId: "env_1",
        path: "charts/demo.html",
      },
      url: "/api/v1/environments/env_1/files/charts/demo.html",
      content: "<html><body>ok</body></html>",
      sha256:
        "43906c1e3783f6cd8c0276141ea59b04ee0a176b818eea6b28fe178ac4978992",
    });
    expect(harness.sdk.callsTo("files.read")).toHaveLength(1);
  });

  it("reads thread storage without resolving the workspace", async () => {
    const storageRootPath = "/thread-storage/thr_1";

    const { harness } = await load({
      threads: {
        storageLocation: (args) => {
          expect(args).toEqual({ threadId: "thr_1" });

          return { hostId: HOST_ID, storageRootPath };
        },
      },
      files: {
        read: (args) => {
          expect(args).toEqual({
            path: path.resolve(storageRootPath, "reports/result.html"),
            rootPath: storageRootPath,
            hostId: HOST_ID,
          });

          return {
            content: "<p>héllo ✓</p>",
            contentEncoding: "utf8",
            sizeBytes: 18,
            sha256: "abc",
          };
        },
      },
    });

    const result = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      file: "reports/result.html",
      source: "thread-storage",
    });

    expect(result).toEqual({
      kind: "html",
      file: "reports/result.html",
      source: "thread-storage",
      target: {
        kind: "thread-storage",
        threadId: "thr_1",
        path: "reports/result.html",
      },
      url: "/api/v1/threads/thr_1/thread-storage/files/reports/result.html",
      content: "<p>héllo ✓</p>",
      sha256:
        "ad344ed9c56c098c1c6ca20793a161ddde1618a84c6a051d71fcfdf6f3a5f7ff",
    });
    expect(harness.sdk.callsTo("threads.storageLocation")).toHaveLength(1);
    expect(harness.sdk.callsTo("threads.get")).toHaveLength(0);
    expect(harness.sdk.callsTo("files.read")).toHaveLength(1);
  });

  it("rejects absolute and traversing file attributes before reading", async () => {
    const { harness } = await load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: () => {
          throw new Error("should not read");
        },
      },
    });

    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "/tmp/x.html",
      }),
    ).rejects.toThrow(/source-relative/);
    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "../etc/passwd.html",
      }),
    ).rejects.toThrow(/traversal|escape/);
    await expect(
      harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "notes.txt",
      }),
    ).rejects.toThrow(/\.html/);
    expect(harness.sdk.callsTo("files.read")).toHaveLength(0);
  });

  it("maps missing files and rejects non-utf8 or oversized content", async () => {
    const missingHost = await load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: () => {
          throw Object.assign(new Error("not found"), { status: 404 });
        },
      },
    });

    await expect(
      missingHost.harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "gone.html",
      }),
    ).resolves.toEqual({ kind: "not-found", file: "gone.html" });

    const binaryHost = await load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: () => ({
          content: "????",
          contentEncoding: "base64",
          sizeBytes: 4,
        }),
      },
    });

    await expect(
      binaryHost.harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "bin.html",
      }),
    ).rejects.toThrow(/UTF-8/);

    const hugeHost = await load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: () => ({
          content: "",
          contentEncoding: "utf8",
          sizeBytes: MAX_PREVIEW_BYTES + 1,
        }),
      },
    });

    await expect(
      hugeHost.harness.callRpc("preparePreview", {
        threadId: "thr_1",
        file: "big.html",
      }),
    ).rejects.toThrow(/too large/);
  });

  function pageWithSiblingImage() {
    return load({
      threads: { get: () => threadWithEnv() },
      files: {
        read: (args) => {
          const { path: file } = args as { path: string };

          if (file === path.resolve(ROOT, "demo/index.html")) {
            return {
              content: '<img src="shot.png"><img src="../../outside.png">',
              contentEncoding: "utf8",
              sizeBytes: 50,
              sha256: "abc",
            };
          }

          return {
            content: Buffer.from("png").toString("base64"),
            contentEncoding: "base64",
            mimeType: "image/png",
            sizeBytes: 3,
            sha256: "def",
          };
        },
      },
    });
  }

  it("inlines sibling assets so the sandboxed frame needs no session to load them", async () => {
    const { harness } = await pageWithSiblingImage();

    const result = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      embedAssets: true,
      file: "demo/index.html",
    });

    expect(result).toMatchObject({
      kind: "html",
      content: `<img src="data:image/png;base64,${Buffer.from("png").toString("base64")}"><img src="../../outside.png">`,
    });
    expect(harness.sdk.callsTo("files.read")).toEqual([
      [
        expect.objectContaining({
          path: path.resolve(ROOT, "demo/index.html"),
        }),
      ],
      [
        {
          path: path.resolve(ROOT, "demo/shot.png"),
          rootPath: ROOT,
          hostId: HOST_ID,
        },
      ],
    ]);
  });

  it("returns the page untouched and reads no assets while embedding is off", async () => {
    const { harness } = await pageWithSiblingImage();

    const result = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      embedAssets: false,
      file: "demo/index.html",
    });

    expect(result).toMatchObject({
      kind: "html",
      content: '<img src="shot.png"><img src="../../outside.png">',
    });
    expect(harness.sdk.callsTo("files.read")).toHaveLength(1);
  });

  it("defaults embedAssets from the plugin setting (enabled by default) and respects setting updates", async () => {
    const { harness } = await pageWithSiblingImage();

    const embedded = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      file: "demo/index.html",
    });

    expect(embedded).toMatchObject({
      kind: "html",
      content: `<img src="data:image/png;base64,${Buffer.from("png").toString("base64")}"><img src="../../outside.png">`,
    });

    await harness.setSettings({ embedAssets: false });

    const untouched = await harness.callRpc("preparePreview", {
      threadId: "thr_1",
      file: "demo/index.html",
    });

    expect(untouched).toMatchObject({
      kind: "html",
      content: '<img src="shot.png"><img src="../../outside.png">',
    });
  });
});

describe("inlineAssets", () => {
  it("reads a workspace page's assets from its environment root", async () => {
    const { harness } = await load({
      environments: {
        get: (args) => {
          expect(args).toEqual({ environmentId: "env_1" });

          return { id: "env_1", hostId: HOST_ID, path: ROOT };
        },
      },
      files: {
        read: () => ({
          content: "body{}",
          contentEncoding: "utf8",
          mimeType: "text/css",
          sizeBytes: 6,
          sha256: "abc",
        }),
      },
    });

    const result = await harness.callRpc("inlineAssets", {
      target: {
        kind: "workspace",
        environmentId: "env_1",
        path: "site/a.html",
      },
      content: '<link rel="stylesheet" href="a.css">',
    });

    expect(result).toEqual({
      content: `<link rel="stylesheet" href="data:text/css;charset=utf-8;base64,${Buffer.from("body{}").toString("base64")}">`,
    });
    expect(harness.sdk.callsTo("files.read")).toEqual([
      [
        {
          path: path.resolve(ROOT, "site/a.css"),
          rootPath: ROOT,
          hostId: HOST_ID,
        },
      ],
    ]);
  });

  it("rejects a page path that escapes its source before resolving it", async () => {
    const { harness } = await load({
      threads: {
        storageLocation: () => ({ hostId: HOST_ID, storageRootPath: "/s" }),
      },
      files: { read: () => ({ content: "", contentEncoding: "utf8" }) },
    });

    await expect(
      harness.callRpc("inlineAssets", {
        target: {
          kind: "thread-storage",
          threadId: "thr_1",
          path: "../x.html",
        },
        content: '<img src="a.png">',
      }),
    ).rejects.toThrow(/traversal|escape/);
    expect(harness.sdk.calls).toHaveLength(0);
  });
});

describe("agent contract", () => {
  const context = {
    pluginMetadata: {},
    thread: {
      id: "thr_1",
      title: null,
      parentThreadId: null,
      sourceThreadId: null,
      experimental_visibility: "visible" as const,
    },
    project: {
      id: "proj_1",
      kind: "standard" as const,
      name: "p",
      gitRemoteUrl: null,
    },
    environment: {
      id: "env_1",
      name: null,
      path: ROOT,
      branchName: null,
      workspaceProvisionType: null,
    },
    host: { id: HOST_ID, name: "host" },
    provider: {
      id: "claude-code",
      model: "m",
      capabilities: { supportsNativeUserQuestion: true },
    },
    origin: { kind: null, pluginId: null },
  };

  it("tells agents what the renderer does and when to use it, with its skill and validator", async () => {
    const host = createFakePluginHost({
      pluginId: "inline-vis",
      sdk: {},
      agentSkillIds: ["inline-vis"],
    });

    await plugin(host.api);
    const resolved = await host.harness.resolveAgentConfiguration(context);

    expect(resolved.skills).toEqual(["inline-vis"]);
    expect(resolved.tools.map((tool) => tool.name)).toEqual([
      INLINE_VIS_VALIDATE_TOOL,
    ]);
    expect(resolved.instructions).toBe(INLINE_VIS_AGENT_INSTRUCTIONS);
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain("65,536 characters");
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain(INLINE_VIS_VALIDATE_TOOL);
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain("unprompted");
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain(
      "at most one visual per reply",
    );
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain("mermaid");
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain("omnyo-ui");
    expect(INLINE_VIS_AGENT_INSTRUCTIONS).toContain('source="thread-storage"');
    expect(INLINE_VIS_AGENT_INSTRUCTIONS.length).toBeLessThan(1_400);
  });

  it("reports each problem in a draft by line", async () => {
    const host = createFakePluginHost({ pluginId: "inline-vis", sdk: {} });
    await plugin(host.api);

    await expect(
      host.harness.callAgentTool(INLINE_VIS_VALIDATE_TOOL, {
        markdown: "Intro\n\n```inline-vis\n<p>ok</p>\n```\n",
      }),
    ).resolves.toBe("Checked 1 fence: no problems.");

    const report = await host.harness.callAgentTool(INLINE_VIS_VALIDATE_TOOL, {
      markdown:
        '```inline-vis\n<script>fetch("/api")</script>\n```\n::inline-vis{file="/etc/a.html"}',
    });

    expect(report).toMatch(
      /^Checked 1 fence and 1 directive: 2 errors, 0 warnings\./,
    );
    expect(report).toContain("error (line 1): Network requests");
    expect(report).toContain('error (line 4): "file" must be source-relative');
  });
});
