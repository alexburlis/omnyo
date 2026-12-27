import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { experimental_isRecord as isRecord } from "@omnyo/plugin-sdk";
import {
  createFakePluginHost,
  createTempDirTracker,
  makeHostResponse,
} from "@omnyo/plugin-sdk/testing";
import simpleNotes from "./server";

const tempDirs = createTempDirTracker("omnyo-simple-notes-");

let lastNotebookDir = "";

afterEach(() => {
  lastNotebookDir = "";
  tempDirs.cleanup();
});

async function loadNotebook(
  notes: Record<string, string>,
  watchVault?: NonNullable<Parameters<typeof simpleNotes>[1]>,
) {
  const directory = tempDirs.create();
  lastNotebookDir = directory;
  await Promise.all(
    Object.entries(notes).map(([name, content]) =>
      writeFile(path.join(directory, name), content),
    ),
  );

  const host = createFakePluginHost({
    pluginId: "simple-notes",
    sdk: {
      files: {
        listPaths: async () => ({
          paths: Object.keys(notes).map((name) => ({
            kind: "file" as const,
            path: name,
            name,
            score: 0,
            positions: [],
          })),
          truncated: false,
        }),
        read: async ({ path: filePath }) => {
          const content = await readFile(filePath, "utf8");

          return {
            path: filePath,
            content,
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: Buffer.byteLength(content),
            modifiedAtMs: 1,
            sha256: "test-sha",
          };
        },
        write: async () => ({
          outcome: "written" as const,
          sha256: "written-sha",
          sizeBytes: 1,
        }),
        mkdir: async () => ({ ok: true as const }),
        move: async () => ({ ok: true as const }),
        remove: async () => ({ ok: true as const }),
        createPreview: async () => ({
          baseUrl: "/api/v1/file-previews/test",
          expiresAtMs: Date.now() + 60_000,
        }),
      },
      hosts: { list: async () => [] },
    },
  });

  await simpleNotes(host.api, watchVault);
  host.api.storage
    .database()
    .prepare("UPDATE vaults SET root_path = ? WHERE id = 'personal'")
    .run(directory);
  host.harness.sdk.calls.length = 0;

  return host;
}

interface VirtualFile {
  content: string;
  contentEncoding: "base64" | "utf8";
  modifiedAtMs: number;
}

function virtualSha(file: VirtualFile): string {
  return createHash("sha256")
    .update(Buffer.from(file.content, file.contentEncoding))
    .digest("hex");
}

async function loadVirtualSyncVault(initial: Record<string, VirtualFile>) {
  const files = new Map<string, VirtualFile>(Object.entries(initial));
  const directories = new Set<string>(["/vault", "/work"]);
  let concurrentWrite: { path: string; content: string } | null = null;
  let failedWrite: { path: string; afterCommit: boolean } | null = null;

  const addParents = (filePath: string) => {
    let current = path.posix.dirname(filePath);

    while (current !== "/" && !directories.has(current)) {
      directories.add(current);
      current = path.posix.dirname(current);
    }
  };

  for (const filePath of files.keys()) addParents(filePath);

  const setUtf8 = (filePath: string, content: string) => {
    addParents(filePath);
    files.set(filePath, {
      content,
      contentEncoding: "utf8",
      modifiedAtMs: Date.now(),
    });
  };

  const host = createFakePluginHost({
    pluginId: "simple-notes-sync",
    sdk: {
      files: {
        async listPaths(args) {
          const prefix = args.path.endsWith("/") ? args.path : `${args.path}/`;

          const paths = [
            ...(args.includeDirectories
              ? [...directories]
                  .filter((entry) => entry.startsWith(prefix))
                  .map((entry) => ({
                    kind: "directory" as const,
                    path: entry.slice(prefix.length),
                    name: path.posix.basename(entry),
                    score: 0,
                    positions: [],
                  }))
              : []),
            ...(args.includeFiles
              ? [...files.keys()]
                  .filter((entry) => entry.startsWith(prefix))
                  .map((entry) => ({
                    kind: "file" as const,
                    path: entry.slice(prefix.length),
                    name: path.posix.basename(entry),
                    score: 0,
                    positions: [],
                  }))
              : []),
          ];

          return { paths, truncated: false };
        },
        async read(args) {
          const file = files.get(args.path);

          if (!file)
            throw new Error(`ENOENT: Path does not exist: ${args.path}`);

          return {
            path: args.path,
            content: file.content,
            contentEncoding: file.contentEncoding,
            mimeType: file.contentEncoding === "utf8" ? "text/plain" : null,
            sizeBytes: Buffer.from(file.content, file.contentEncoding).length,
            modifiedAtMs: file.modifiedAtMs,
            sha256: virtualSha(file),
          };
        },
        async write(args) {
          const failure = failedWrite?.path === args.path ? failedWrite : null;

          if (failure) failedWrite = null;

          if (failure && !failure.afterCommit)
            throw new Error("Injected write denied");
          const pending = concurrentWrite;

          if (pending && pending.path === args.path) {
            concurrentWrite = null;
            setUtf8(pending.path, pending.content);
            const current = files.get(pending.path);

            if (!current)
              throw new Error("Concurrent test write was not stored");

            return {
              outcome: "conflict" as const,
              currentSha256: virtualSha(current),
            };
          }

          const current = files.get(args.path);
          const currentSha = current ? virtualSha(current) : null;

          if (
            args.expectedSha256 !== undefined &&
            args.expectedSha256 !== currentSha
          ) {
            return { outcome: "conflict" as const, currentSha256: currentSha };
          }

          const next = {
            content: args.content,
            contentEncoding: args.contentEncoding ?? "utf8",
            modifiedAtMs: Date.now(),
          } satisfies VirtualFile;

          addParents(args.path);
          files.set(args.path, next);

          if (failure) throw new Error("Injected response lost after write");

          return {
            outcome: "written" as const,
            sha256: virtualSha(next),
            sizeBytes: Buffer.from(next.content, next.contentEncoding).length,
          };
        },
        async mkdir(args) {
          directories.add(args.path);
          addParents(args.path);

          return { ok: true as const };
        },
        async remove(args) {
          if (files.delete(args.path)) return { ok: true as const };

          if (!directories.has(args.path))
            throw new Error(`ENOENT: Path does not exist: ${args.path}`);
          const prefix = `${args.path}/`;

          if (
            !args.recursive &&
            ([...files.keys()].some((entry) => entry.startsWith(prefix)) ||
              [...directories].some((entry) => entry.startsWith(prefix)))
          )
            throw new Error("Directory is not empty");
          directories.delete(args.path);

          for (const entry of files.keys())
            if (entry.startsWith(prefix)) files.delete(entry);

          for (const entry of directories)
            if (entry.startsWith(prefix)) directories.delete(entry);

          return { ok: true as const };
        },
        async move(args) {
          const from = args.sourcePath;
          const to = args.destinationPath;

          if (!files.has(from) && !directories.has(from))
            throw new Error("ENOENT");

          if (files.has(to) || directories.has(to)) throw new Error("EEXIST");

          for (const [entry, file] of [...files]) {
            if (entry === from || entry.startsWith(`${from}/`)) {
              files.delete(entry);
              files.set(to + entry.slice(from.length), file);
            }
          }

          for (const entry of [...directories]) {
            if (entry === from || entry.startsWith(`${from}/`)) {
              directories.delete(entry);
              directories.add(to + entry.slice(from.length));
            }
          }

          addParents(to);

          return { ok: true as const };
        },
        async createPreview() {
          return { baseUrl: "/preview", expiresAtMs: Date.now() + 60_000 };
        },
        async list() {
          return { paths: [], truncated: false };
        },
      },
      hosts: { list: async () => [] },
    },
  });

  await simpleNotes(host.api);
  host.api.storage
    .database()
    .prepare("UPDATE vaults SET root_path = ? WHERE id = 'personal'")
    .run("/vault");
  host.harness.sdk.calls.length = 0;

  return {
    ...host,
    files,
    directories,
    setUtf8,
    conflictNextWrite(path: string, content: string) {
      concurrentWrite = { path, content };
    },
    failNextWrite(path: string, afterCommit = false) {
      failedWrite = { path, afterCommit };
    },
  };
}

describe("Omnyo Docs sync state transition", () => {
  const currentPath = "/work/sync/.omnyo-docs-state.json";
  const legacyPath = "/work/sync/.bb-docs-state.json";

  async function legacyWorkspace() {
    const host = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "User bb prose",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/vault/image.bin": {
        content: "AP+AQA==",
        contentEncoding: "base64",
        modifiedAtMs: 1,
      },
    });

    expect(
      (
        await host.harness.runCli(
          ["pull", "--all", "--into", "sync", "--json"],
          { cwd: "/work" },
        )
      ).exitCode,
    ).toBe(0);
    const original = host.files.get(currentPath);

    if (!original) throw new Error("Missing current sync state");
    const state = JSON.parse(original.content);
    state.schemaVersion = 1;
    host.setUtf8(legacyPath, JSON.stringify(state));
    host.files.delete(currentPath);
    host.harness.sdk.calls.length = 0;

    return host;
  }

  it("adopts an exact V1 marker and pushes one edit with stable attachment bytes and import receipt", async () => {
    const host = await legacyWorkspace();
    const legacy = host.files.get(legacyPath)?.content;
    host.setUtf8("/work/sync/plan.md", "Edited user bb prose");

    const status = await host.harness.runCli(["status", "sync", "--json"], {
      cwd: "/work",
    });

    expect(status.exitCode).toBe(4);
    expect(JSON.parse(status.stdout ?? "{}")).toMatchObject({
      writes: ["plan.md"],
    });
    const imported = JSON.parse(host.files.get(currentPath)?.content ?? "{}");
    expect(imported).toMatchObject({
      schemaVersion: 2,
      legacyImport: {
        formatVersion: 1,
        sourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    expect(
      (await host.harness.runCli(["push", "sync", "--json"], { cwd: "/work" }))
        .exitCode,
    ).toBe(0);

    const remoteWrites = host.harness.sdk
      .callsTo("files.write")
      .filter(
        ([args]) =>
          isRecord(args) &&
          typeof args.path === "string" &&
          args.path.startsWith("/vault/"),
      );

    expect(remoteWrites).toHaveLength(1);
    expect(host.files.get("/vault/plan.md")?.content).toBe(
      "Edited user bb prose",
    );
    expect(host.files.get("/vault/image.bin")?.content).toBe("AP+AQA==");
    expect(host.files.get(legacyPath)?.content).toBe(legacy);
    expect(
      JSON.parse(host.files.get(currentPath)?.content ?? "{}").legacyImport,
    ).toEqual(imported.legacyImport);
    expect(
      (
        await host.harness.runCli(["status", "sync", "--json"], {
          cwd: "/work",
        })
      ).exitCode,
    ).toBe(0);
    expect(
      (await host.harness.runCli(["push", "sync", "--json"], { cwd: "/work" }))
        .exitCode,
    ).toBe(0);
    expect(
      host.harness.sdk
        .callsTo("files.write")
        .filter(
          ([args]) =>
            isRecord(args) &&
            typeof args.path === "string" &&
            args.path.startsWith("/vault/"),
        ),
    ).toHaveLength(1);
  });

  it("refuses a conflicting destination without remote writes", async () => {
    const host = await legacyWorkspace();
    const legacy = JSON.parse(host.files.get(legacyPath)?.content ?? "{}");
    host.setUtf8(
      currentPath,
      JSON.stringify({
        ...legacy,
        schemaVersion: 2,
        vault: { id: "foreign", name: "Other" },
      }),
    );
    const before = new Map(host.files);

    const result = await host.harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("sync states conflict");
    expect(host.files).toEqual(before);
    expect(host.harness.sdk.callsTo("files.write")).toEqual([]);
  });

  it("refuses an old writer changing an accepted source marker", async () => {
    const host = await legacyWorkspace();
    expect(
      (await host.harness.runCli(["status", "sync"], { cwd: "/work" }))
        .exitCode,
    ).toBe(0);
    const source = JSON.parse(host.files.get(legacyPath)?.content ?? "{}");
    source.pulledAt = "2026-11-04T00:00:00.000Z";
    host.setUtf8(legacyPath, JSON.stringify(source));
    host.harness.sdk.calls.length = 0;

    const result = await host.harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("changed after import");
    expect(host.harness.sdk.callsTo("files.write")).toEqual([]);
  });

  it.each([false, true])(
    "recovers an interrupted local import without remote effects: committed=%s",
    async (afterCommit) => {
      const host = await legacyWorkspace();
      const legacy = host.files.get(legacyPath)?.content;
      host.failNextWrite(currentPath, afterCommit);
      expect(
        (
          await host.harness.runCli(["push", "sync", "--json"], {
            cwd: "/work",
          })
        ).exitCode,
      ).toBe(1);
      expect(host.files.get("/vault/plan.md")?.content).toBe("User bb prose");
      expect(host.files.has(currentPath)).toBe(afterCommit);
      expect(host.files.get(legacyPath)?.content).toBe(legacy);
      expect(
        (
          await host.harness.runCli(["status", "sync", "--json"], {
            cwd: "/work",
          })
        ).exitCode,
      ).toBe(0);
      expect(
        host.harness.sdk
          .callsTo("files.write")
          .filter(
            ([args]) =>
              isRecord(args) &&
              typeof args.path === "string" &&
              args.path.startsWith("/vault/"),
          ),
      ).toEqual([]);
    },
  );

  it("refuses a concurrent target creation and leaves it intact", async () => {
    const host = await legacyWorkspace();
    host.conflictNextWrite(currentPath, "concurrent user bytes");

    const result = await host.harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(result.exitCode).toBe(1);
    expect(host.files.get(currentPath)?.content).toBe("concurrent user bytes");
    expect(host.files.get("/vault/plan.md")?.content).toBe("User bb prose");
  });
});

describe("Docs RPC contract", () => {
  it("returns HTTP 400 envelopes for invalid JSON and request input", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });

    const invalidJson = await harness.fetchHttp("POST", "/read", {
      headers: { "content-type": "application/json" },
      body: "{",
    });

    expect(invalidJson.status).toBe(400);
    await expect(invalidJson.json()).resolves.toMatchObject({
      ok: false,
      error: { code: "invalid_json" },
    });

    const invalidInput = await harness.fetchHttp("POST", "/read", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../outside.md" }),
    });

    expect(invalidInput.status).toBe(400);
    await expect(invalidInput.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: ["path"] }],
      },
    });

    const invalidContent = await harness.fetchHttp("POST", "/write", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "plan.md", content: 42 }),
    });

    expect(invalidContent.status).toBe(400);
    await expect(invalidContent.json()).resolves.toMatchObject({
      ok: false,
      error: {
        code: "invalid_input",
        issues: [{ path: ["content"] }],
      },
    });
  });
});

async function waitForSignal(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for signal");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("Docs mention provider", () => {
  it("shares note reads across overlapping searches and subsequent keystrokes", async () => {
    const { harness } = await loadNotebook({
      "roadmap.md": "# Product Roadmap\n\nQuarterly priorities",
      "meeting.md": "# Standup\n\nLaunch checklist",
    });

    const provider = harness.registrations.mentionProviders[0]!;

    const search = (query: string) =>
      provider.search({ trigger: "@", query, projectId: null, threadId: null });

    const [roadmap, meeting] = await Promise.all([
      search("roadmap"),
      search("launch"),
    ]);

    expect(roadmap.map((item) => item.title)).toEqual(["Product Roadmap"]);
    expect(meeting.map((item) => item.title)).toEqual(["Standup"]);
    expect(await search("quarterly")).toEqual(roadmap);
    expect(harness.sdk.callsTo("files.listPaths")).toHaveLength(1);
    expect(harness.sdk.callsTo("files.read")).toHaveLength(2);
  });

  it("refreshes cached mentions after saves, moves, deletions, and external edits", async () => {
    const { harness, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "# Original",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const provider = harness.registrations.mentionProviders[0]!;

    const search = () =>
      provider.search({
        trigger: "@",
        query: "",
        projectId: null,
        threadId: null,
      });

    expect(await search()).toMatchObject([{ title: "Original" }]);
    await harness.callRpc("saveNote", { path: "plan.md", content: "# Saved" });
    expect(await search()).toMatchObject([{ title: "Saved" }]);
    await harness.callRpc("saveOpenedFile", {
      source: {
        kind: "host",
        threadId: null,
        projectId: null,
        environmentId: null,
      },
      path: "/vault/plan.md",
      content: "# Edited in file opener",
    });
    expect(await search()).toMatchObject([{ title: "Edited in file opener" }]);
    await harness.callRpc("movePath", { from: "plan.md", to: "renamed.md" });
    expect(await search()).toMatchObject([{ id: "personal:renamed.md" }]);

    setUtf8("/vault/renamed.md", "# External edit");
    expect(await provider.resolve("personal:renamed.md")).toMatchObject({
      context: expect.stringContaining("# External edit"),
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 10_001);

    try {
      expect(await search()).toMatchObject([{ title: "External edit" }]);
    } finally {
      clock.mockRestore();
    }

    await harness.callRpc("deletePath", { path: "renamed.md" });
    expect(await search()).toEqual([]);
  });

  it("retries a failed vault scan instead of caching the failure", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });

    const listPaths = vi
      .fn()
      .mockRejectedValueOnce(new Error("Host offline"))
      .mockResolvedValue({
        paths: [
          {
            kind: "file",
            path: "plan.md",
            name: "plan.md",
            score: 0,
            positions: [],
          },
        ],
        truncated: false,
      });

    harness.sdk.stub("files.listPaths", listPaths);
    const provider = harness.registrations.mentionProviders[0]!;

    const context = {
      trigger: "@" as const,
      query: "plan",
      projectId: null,
      threadId: null,
    };

    await expect(provider.search(context)).rejects.toThrow("Host offline");
    expect(await provider.search(context)).toMatchObject([{ title: "Plan" }]);
    expect(listPaths).toHaveBeenCalledTimes(2);
  });

  it("bounds parallel summary reads while preserving tied result order", async () => {
    const { harness } = await loadNotebook(
      Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`plan-${i}.md`, "# Plan"]),
      ),
    );

    let active = 0;
    let peak = 0;
    harness.sdk.stub("files.read", async () => {
      active++;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active--;

      return {
        path: "/plan.md",
        content: "# Plan",
        contentEncoding: "utf8",
        sizeBytes: 6,
        modifiedAtMs: 1,
        sha256: "test-sha",
      };
    });

    const rows = await harness.registrations.mentionProviders[0]!.search({
      trigger: "@",
      query: "plan",
      projectId: null,
      threadId: null,
    });

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(rows.map((row) => row.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `personal:plan-${i}.md`),
    );
  });

  it("searches note titles, previews, and filenames", async () => {
    const { harness } = await loadNotebook({
      "roadmap.md": "# Product Roadmap\n\nQuarterly priorities",
      "meeting-notes.md": "# Standup\n\nLaunch checklist",
    });

    const provider = harness.registrations.mentionProviders[0]!;

    expect(provider).toMatchObject({
      id: "note",
      label: "Docs",
      triggers: ["@"],
    });
    await expect(
      provider.search({
        trigger: "@",
        query: "launch",
        projectId: null,
        threadId: null,
      }),
    ).resolves.toEqual([
      {
        id: "personal:meeting-notes.md",
        title: "Standup",
        subtitle: "Personal · Launch checklist",
        icon: "FileText",
      },
    ]);
  });

  it("ignores YAML frontmatter when deriving note titles and previews", async () => {
    const { harness } = await loadNotebook({
      "defensibility.md": [
        "---",
        "type: knowledge",
        "summary: Product strategy metadata",
        "---",
        "# AI application-layer defensibility",
        "",
        "Durable product strategy.",
      ].join("\n"),
    });

    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "defensibility",
        projectId: null,
        threadId: null,
      }),
    ).resolves.toEqual([
      {
        id: "personal:defensibility.md",
        title: "AI application-layer defensibility",
        subtitle: "Personal · Durable product strategy.",
        icon: "FileText",
      },
    ]);
  });

  it("uses a YAML frontmatter title when the body has no document heading", async () => {
    const { harness } = await loadNotebook({
      "california-report.md": [
        "---",
        'title: "6th Annual Report: Evaluation of California\'s Caregiver Services"',
        "type: knowledge",
        "---",
        "## Key findings used in wiki",
        "",
        "CareNav assessments identify unmet caregiver needs.",
      ].join("\n"),
    });

    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "california",
        projectId: null,
        threadId: null,
      }),
    ).resolves.toEqual([
      {
        id: "personal:california-report.md",
        title:
          "6th Annual Report: Evaluation of California's Caregiver Services",
        subtitle:
          "Personal · Key findings used in wiki CareNav assessments identify unmet caregiver needs.",
        icon: "FileText",
      },
    ]);
  });

  it("drops only a heading that repeats the frontmatter title", async () => {
    const { harness } = await loadNotebook({
      "echoed-title.md": [
        "---",
        "title: Caregiver services",
        "---",
        "# Caregiver services",
        "",
        "CareNav assessments identify unmet caregiver needs.",
      ].join("\n"),
    });

    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "echoed",
        projectId: null,
        threadId: null,
      }),
    ).resolves.toEqual([
      {
        id: "personal:echoed-title.md",
        title: "Caregiver services",
        subtitle:
          "Personal · CareNav assessments identify unmet caregiver needs.",
        icon: "FileText",
      },
    ]);
  });

  it("keeps a section opened by a thematic break in the preview", async () => {
    const { harness } = await loadNotebook({
      "thematic-break.md": "---\n\nSome intro text.\n\n---\n\nMore text.\n",
    });

    const provider = harness.registrations.mentionProviders[0]!;

    await expect(
      provider.search({
        trigger: "@",
        query: "thematic",
        projectId: null,
        threadId: null,
      }),
    ).resolves.toMatchObject([
      { subtitle: "Personal · Some intro text. More text." },
    ]);
  });

  it("resolves the note's current content at send time", async () => {
    const { harness } = await loadNotebook({
      "ideas.md": "# Fresh Ideas\n\nBuild the mention flow.",
    });

    const provider = harness.registrations.mentionProviders[0]!;

    await expect(provider.resolve("personal:ideas.md")).resolves.toEqual({
      context:
        "Docs document (personal/ideas.md):\nSHA-256: test-sha\n\n# Fresh Ideas\n\nBuild the mention flow.\n\nProposal version: none. Use omnyo docs propose to suggest changes for approval.",
    });
    expect(harness.sdk.callsTo("files.read")).toEqual([
      [
        {
          path: path.join(lastNotebookDir!, "ideas.md"),
          rootPath: lastNotebookDir,
        },
      ],
    ]);
  });
});

describe("Docs vault operations", () => {
  it.each([false, true])(
    "lists vaults with current host records when file listing fails: %s",
    async (listingFails) => {
      const { harness } = await loadNotebook({ "draft.md": "# Draft" });
      const host = makeHostResponse();
      harness.sdk.stub("hosts.list", async () => [host]);

      if (listingFails) {
        harness.sdk.stub("files.listPaths", async () => {
          throw new Error("Host unavailable");
        });
      }

      await expect(
        harness.behavior.callRpc("listNotes", { vaultId: "personal" }),
      ).resolves.toMatchObject({
        vaults: [expect.objectContaining({ id: "personal" })],
        hosts: [
          expect.objectContaining({
            id: host.id,
            name: host.name,
            status: host.status,
          }),
        ],
        notes: listingFails
          ? []
          : [expect.objectContaining({ path: "draft.md" })],
        error: listingFails ? "Host unavailable" : null,
      });
    },
  );

  it("creates the initial Personal vault without exposing a folder setting", async () => {
    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: { mkdir: async () => ({ ok: true as const }) },
      },
    });

    await simpleNotes(host.api);

    const result = await host.harness.runCli(["vaults", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      {
        id: "personal",
        name: "Personal",
        hostId: null,
        rootPath: path.join(os.homedir(), "Notes"),
      },
    ]);
    await expect(
      host.harness.setSettings({ directory: "/Elsewhere" }),
    ).rejects.toThrow('unknown setting "directory"');
  });

  it("keeps a frontmatter-managed document at its existing path", async () => {
    const { harness } = await loadNotebook({
      "stable-wiki-slug.md": [
        "---",
        "title: A different display title",
        "type: knowledge",
        "---",
        "# A different display title",
      ].join("\n"),
    });

    await expect(
      harness.callRpc("renameToTitle", {
        vaultId: "personal",
        path: "stable-wiki-slug.md",
      }),
    ).resolves.toEqual({ path: "stable-wiki-slug.md" });
    expect(harness.sdk.callsTo("files.move")).toEqual([]);
  });

  it("still follows the H1 when frontmatter has no title", async () => {
    const { harness } = await loadNotebook({
      "old-slug.md": ["---", "tags: [a]", "---", "# Brand new title"].join(
        "\n",
      ),
    });

    await expect(
      harness.callRpc("renameToTitle", {
        vaultId: "personal",
        path: "old-slug.md",
      }),
    ).resolves.toEqual({ path: "brand-new-title.md" });
    expect(harness.sdk.callsTo("files.move")).toHaveLength(1);
  });

  it("round-trips a folder edit through pull and push without changing binary assets", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plans/plan.md": {
        content: "# Plan\n\nOriginal\n",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/vault/plans/image.bin": {
        content: "AP+AQA==",
        contentEncoding: "base64",
        modifiedAtMs: 1,
      },
    });

    const pulled = await harness.runCli(
      ["pull", "plans", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );

    expect(pulled).toMatchObject({ exitCode: 0 });
    expect(files.get("/work/sync/plans/image.bin")).toMatchObject({
      content: "AP+AQA==",
      contentEncoding: "base64",
    });
    expect(files.has("/work/sync/.omnyo-docs-state.json")).toBe(true);

    setUtf8("/work/sync/plans/plan.md", "# Plan\n\nEdited locally\n");

    const status = await harness.runCli(
      ["status", "sync", "--diff", "--json"],
      { cwd: "/work" },
    );

    expect(status.exitCode).toBe(4);
    expect(JSON.parse(status.stdout ?? "{}")).toMatchObject({
      outcome: "planned",
      writes: ["plans/plan.md"],
    });

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(0);
    expect(files.get("/vault/plans/plan.md")?.content).toBe(
      "# Plan\n\nEdited locally\n",
    );
    expect(files.get("/vault/plans/image.bin")?.content).toBe("AP+AQA==");
  });

  it("pushes newly created local files with create-only semantics", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plans/existing.md": {
        content: "existing",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    await harness.runCli(
      ["pull", "plans", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );
    setUtf8("/work/sync/plans/new.md", "created locally");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(0);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "pushed",
      writes: ["plans/new.md"],
    });
    expect(files.get("/vault/plans/new.md")?.content).toBe("created locally");
  });

  it("keeps a single-file workspace usable after an explicit deletion", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({});

    const run = (...args: string[]) =>
      harness.runCli([...args, "--json"], { cwd: "/work" });

    setUtf8("/vault/plan.md", "body");
    expect((await run("pull", "plan.md", "--into", "sync")).exitCode).toBe(0);
    files.delete("/work/sync/plan.md");
    expect((await run("push", "sync", "--delete")).exitCode).toBe(0);
    expect(files.has("/vault/plan.md")).toBe(false);
    expect((await run("status", "sync")).exitCode).toBe(0);
    expect((await run("pull", "plan.md", "--into", "other")).exitCode).not.toBe(
      0,
    );
    setUtf8("/work/sync/plan.md", "restored");
    expect((await run("push", "sync")).exitCode).toBe(0);
    expect(files.get("/vault/plan.md")?.content).toBe("restored");
  });

  async function syncWorkspace() {
    const host = await loadVirtualSyncVault({});
    host.setUtf8("/vault/Plan.md", "base");
    host.directories.add("/vault/empty");

    const run = (...args: string[]) =>
      host.harness.runCli([...args, "--json"], { cwd: "/work" });

    const pull = () => run("pull", "--all", "--into", "sync");
    expect((await pull()).exitCode).toBe(0);

    return { ...host, run, pull };
  }

  it("protects a local file that replaced a remotely removed directory before applying other writes", async () => {
    const { files, directories, setUtf8, pull } = await syncWorkspace();
    directories.delete("/work/sync/empty");
    setUtf8("/work/sync/empty", "only copy");
    directories.delete("/vault/empty");
    setUtf8("/vault/Plan.md", "remote edit");

    const result = await pull();
    expect(files.get("/work/sync/empty")?.content).toBe("only copy");
    expect(files.get("/work/sync/Plan.md")?.content).toBe("base");
    expect(result.exitCode).toBe(3);
  });

  it("preserves the prior workspace and manifest on a case-only vault rename", async () => {
    const { files, setUtf8, pull } = await syncWorkspace();
    const marker = "/work/sync/.omnyo-docs-state.json";
    const original = files.get(marker);
    files.delete("/vault/Plan.md");
    setUtf8("/vault/plan.md", "base");

    const result = await pull();
    expect(result.exitCode).toBe(3);
    expect(files.get("/work/sync/Plan.md")?.content).toBe("base");
    expect(files.has("/work/sync/plan.md")).toBe(false);
    expect(files.get(marker)).toEqual(original);
  });

  it("never adopts an unseen vault revision for a later explicit deletion", async () => {
    const { files, setUtf8, run } = await syncWorkspace();
    files.delete("/work/sync/Plan.md");
    setUtf8("/vault/Plan.md", "only remote copy");

    const implicit = await run("push", "sync");
    const explicit = await run("push", "sync", "--delete");
    expect(files.get("/vault/Plan.md")?.content).toBe("only remote copy");
    expect(implicit.exitCode).toBe(3);
    expect(explicit.exitCode).toBe(3);
  });

  it("shows inserted and deleted text with empty hunk ranges during a dry run", async () => {
    const { files, setUtf8, run } = await syncWorkspace();
    files.delete("/work/sync/Plan.md");
    setUtf8("/work/sync/note.md", "new");
    const result = await run("push", "sync", "--delete", "--diff", "--dry-run");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout ?? "{}").diffs).toEqual(
      expect.arrayContaining([
        expect.stringContaining("@@ -0,0 +1,1 @@\n+new"),
        expect.stringContaining("@@ -1,1 +0,0 @@\n-base"),
      ]),
    );
    expect(files.get("/vault/Plan.md")?.content).toBe("base");
    expect(files.has("/vault/note.md")).toBe(false);
  });

  it("refuses a directory removal that now names a vault file before applying any writes", async () => {
    const { files, harness } = await syncWorkspace();
    await expect(
      harness.callRpc("syncApply", {
        vaultId: "personal",
        writes: [
          {
            path: "new.md",
            content: "unrelated",
            contentEncoding: "utf8",
            expectedSha256: null,
          },
        ],
        deletes: [],
        directories: [],
        deleteDirectories: ["Plan.md"],
        dryRun: false,
      }),
    ).rejects.toThrow(/directory was replaced by a file/i);
    expect(files.get("/vault/Plan.md")?.content).toBe("base");
    expect(files.has("/vault/new.md")).toBe(false);
  });

  it("keeps a dry run from approving a conflicting case rename", async () => {
    const { files, run, setUtf8 } = await syncWorkspace();
    files.delete("/work/sync/Plan.md");
    setUtf8("/work/sync/plan.md", "replacement");
    const result = await run("push", "sync", "--delete", "--dry-run");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("collide");
    expect(files.get("/vault/Plan.md")?.content).toBe("base");
  });

  it("reports failed writes and late conflicts in human-readable output", async () => {
    const { harness, setUtf8, failNextWrite, conflictNextWrite } =
      await syncWorkspace();

    setUtf8("/work/sync/Plan.md", "edit");
    failNextWrite("/vault/Plan.md");
    const failed = await harness.runCli(["push", "sync"], { cwd: "/work" });
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stdout).toContain("Injected");
    conflictNextWrite("/vault/Plan.md", "remote edit");
    const conflict = await harness.runCli(["push", "sync"], { cwd: "/work" });
    expect(conflict.exitCode).toBe(3);
    expect(conflict.stdout).toContain("1 conflict(s)");
    expect(conflict.stdout).toContain("currentSha256");
  });

  it("reconciles remotely and locally deleted empty directories safely", async () => {
    const { harness, files, directories } = await loadVirtualSyncVault({
      "/vault/folder/keep.md": {
        content: "keep",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    directories.add("/vault/folder/remote-gone");
    directories.add("/vault/folder/local-gone");
    await harness.runCli(
      ["pull", "folder", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );

    directories.delete("/vault/folder/remote-gone");

    const refreshed = await harness.runCli(
      ["pull", "folder", "--folder", "--into", "sync", "--json"],
      { cwd: "/work" },
    );

    expect(refreshed.exitCode).toBe(0);
    expect(JSON.parse(refreshed.stdout ?? "{}")).toMatchObject({
      deletedDirectories: ["folder/remote-gone"],
    });
    expect(directories.has("/work/sync/folder/remote-gone")).toBe(false);

    directories.delete("/work/sync/folder/local-gone");

    const safePush = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(safePush.exitCode).toBe(0);
    expect(directories.has("/vault/folder/local-gone")).toBe(true);
    expect(JSON.parse(safePush.stdout ?? "{}")).toMatchObject({
      warnings: [{ path: "folder/local-gone" }],
    });

    const deletingPush = await harness.runCli(
      ["push", "sync", "--delete", "--json"],
      { cwd: "/work" },
    );

    expect(deletingPush.exitCode).toBe(0);
    expect(directories.has("/vault/folder/local-gone")).toBe(false);
    expect(files.has("/vault/folder/keep.md")).toBe(true);
  });

  it("preflights concurrent edits and leaves the vault copy untouched", async () => {
    const { harness, files, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const pulled = await harness.runCli(
      ["pull", "plan.md", "--dir", "sync", "--json"],
      { cwd: "/work" },
    );

    expect(pulled.exitCode).toBe(0);
    setUtf8("/work/sync/plan.md", "local edit");
    setUtf8("/vault/plan.md", "remote edit");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(3);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "conflict",
      conflicts: [
        { path: "plan.md", reason: "both local and vault copies changed" },
      ],
    });
    expect(files.get("/vault/plan.md")?.content).toBe("remote edit");
  });

  it("reports a post-preflight CAS race as a conflict when nothing applied", async () => {
    const { harness, files, setUtf8, conflictNextWrite } =
      await loadVirtualSyncVault({
        "/vault/plan.md": {
          content: "base",
          contentEncoding: "utf8",
          modifiedAtMs: 1,
        },
      });

    await harness.runCli(["pull", "plan.md", "--into", "sync"], {
      cwd: "/work",
    });
    setUtf8("/work/sync/plan.md", "local edit");
    conflictNextWrite("/vault/plan.md", "raced remote edit");

    const pushed = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(pushed.exitCode).toBe(3);
    expect(JSON.parse(pushed.stdout ?? "{}")).toMatchObject({
      outcome: "conflict",
      applied: {
        outcome: "conflict",
        written: [],
        conflicts: [{ path: "plan.md" }],
      },
    });
    expect(files.get("/vault/plan.md")?.content).toBe("raced remote edit");
  });

  it("rejects apply-level path collisions and reports only newly created directories", async () => {
    const { harness, directories } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    directories.add("/vault/existing");

    const emptyApply = {
      vaultId: "personal",
      writes: [],
      deletes: [],
      deleteDirectories: [],
      dryRun: false,
    };

    await expect(
      harness.callRpc("syncApply", {
        ...emptyApply,
        directories: ["New", "new"],
      }),
    ).rejects.toThrow(/collide/);
    await expect(
      harness.callRpc("syncApply", {
        ...emptyApply,
        directories: [],
        writes: [
          {
            path: "PLAN.md",
            content: "collision",
            contentEncoding: "utf8",
            expectedSha256: null,
          },
        ],
      }),
    ).rejects.toThrow(/collide/);

    const applied = await harness.callRpc("syncApply", {
      ...emptyApply,
      directories: ["existing", "created"],
    });

    expect(applied).toMatchObject({
      outcome: "applied",
      createdDirectories: ["created"],
      deletedDirectories: [],
    });
  });

  it("ignores local deletions by default and applies them only with --delete", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/archive/old.md": {
        content: "old",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    await harness.runCli(["pull", "archive", "--folder", "--into", "sync"], {
      cwd: "/work",
    });
    files.delete("/work/sync/archive/old.md");

    const safePush = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(safePush.exitCode).toBe(0);
    expect(files.has("/vault/archive/old.md")).toBe(true);
    expect(JSON.parse(safePush.stdout ?? "{}")).toMatchObject({
      warnings: [{ path: "archive/old.md" }],
    });

    const deletingPush = await harness.runCli(
      ["push", "sync", "--delete", "--json"],
      { cwd: "/work" },
    );

    expect(deletingPush.exitCode).toBe(0);
    expect(files.has("/vault/archive/old.md")).toBe(false);
  });

  it("fails closed on malformed sync state with machine-readable output", async () => {
    const { harness, setUtf8 } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    setUtf8("/work/sync/.bb-docs-state.json", "{not-json");

    const result = await harness.runCli(["push", "sync", "--json"], {
      cwd: "/work",
    });

    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout ?? "{}")).toMatchObject({
      ok: false,
      error: {
        code: "operation_failed",
        message: expect.stringContaining(".bb-docs-state.json is malformed"),
      },
    });
    expect(result.stderr).toContain(".bb-docs-state.json is malformed");
  });

  it("supports whole-vault and single-file scopes and deprecates direct writes", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/a.md": {
        content: "A",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/vault/nested/b.md": {
        content: "B",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    await expect(
      harness.runCli(["pull", "a.md", "--into", "one"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(files.has("/work/one/a.md")).toBe(true);
    expect(files.has("/work/one/nested/b.md")).toBe(false);
    await expect(
      harness.runCli(["pull", "nested/b.md", "--into", "nested-one"], {
        cwd: "/work",
      }),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      harness.runCli(["status", "nested-one"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    await expect(
      harness.runCli(["pull", "--all", "--into", "all"], { cwd: "/work" }),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(files.has("/work/all/nested/b.md")).toBe(true);

    const direct = await harness.runCli([
      "write",
      "legacy.md",
      "--content",
      "legacy",
    ]);

    expect(direct).toMatchObject({ exitCode: 0 });
    expect(direct.stderr).toContain("Deprecated");
  });

  it("renders top-level help successfully and rejects inapplicable flags before mutation", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/plan.md": {
        content: "base",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const help = await harness.runCli(["--help"]);
    expect(help).toMatchObject({ exitCode: 0 });
    expect(help.stdout).toContain("omnyo docs pull");
    expect(help.stdout).toContain("omnyo docs status");
    expect(help.stdout).toContain("omnyo docs push");

    const statusHelp = await harness.runCli(["status", "--help"]);
    expect(statusHelp).toMatchObject({ exitCode: 0 });
    expect(statusHelp.stdout).toContain("Exit 4: changes present");
    expect(statusHelp.stdout).toContain("run omnyo docs push separately");
    expect(statusHelp.stdout).toContain("[<workspace-dir>]");

    const unsafePull = await harness.runCli(
      ["pull", "plan.md", "--into", "sync", "--dry-run", "--json"],
      { cwd: "/work" },
    );

    expect(unsafePull.exitCode).toBe(2);
    expect(JSON.parse(unsafePull.stdout ?? "{}")).toMatchObject({
      ok: false,
      error: {
        code: "unknown_option",
        message: "unknown option '--dry-run'",
      },
    });
    expect(unsafePull.stderr).toContain("unknown option '--dry-run'");
    expect(files.has("/work/sync/plan.md")).toBe(false);

    const unsafeRemove = await harness.runCli([
      "remove",
      "plan.md",
      "--dry-run",
      "--json",
    ]);

    expect(unsafeRemove.exitCode).toBe(2);
    expect(files.has("/vault/plan.md")).toBe(true);

    const noCommand = await harness.runCli([]);
    expect(noCommand.exitCode).toBe(2);
    expect(noCommand.stdout).toContain("omnyo docs <command> [options]");

    const strayArgument = await harness.runCli(["vaults", "personal"]);
    expect(strayArgument.exitCode).toBe(2);
    expect(strayArgument.stderr).toContain("unexpected argument 'personal'");

    const missingOptions = await harness.runCli(["write", "plan.md"]);
    expect(missingOptions.exitCode).toBe(2);
    expect(missingOptions.stderr).toContain(
      "missing required options: --content",
    );

    const missingArguments = await harness.runCli(["move"]);
    expect(missingArguments.exitCode).toBe(2);
    expect(missingArguments.stderr).toContain(
      "missing required arguments: <from>, <to>",
    );

    const combined = await harness.runCli(
      ["pull", "--all", "--folder", "--into", "sync"],
      { cwd: "/work" },
    );

    expect(combined.exitCode).toBe(2);
    expect(combined.stderr).toContain("--all and --folder cannot be combined");
    expect(files.has("/work/sync/plan.md")).toBe(false);
  });

  it("keeps CLI removal non-recursive unless --recursive is passed", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const rootPath = lastNotebookDir!;

    await expect(harness.runCli(["remove", "empty"])).resolves.toMatchObject({
      exitCode: 0,
    });
    await expect(
      harness.runCli(["remove", "archive", "--recursive"]),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(harness.sdk.callsTo("files.remove")).toEqual([
      [
        {
          path: path.join(rootPath, "empty"),
          rootPath,
          recursive: false,
        },
      ],
      [
        {
          path: path.join(rootPath, "archive"),
          rootPath,
          recursive: true,
        },
      ],
    ]);
  });

  it("persists a manual file order per vault folder", async () => {
    const { harness } = await loadNotebook({
      "first.md": "# First",
      "second.md": "# Second",
    });

    await expect(
      harness.callRpc("reorderFiles", {
        vaultId: "personal",
        parent: "",
        paths: ["second.md", "first.md"],
      }),
    ).resolves.toEqual({ paths: ["second.md", "first.md"] });

    await expect(
      harness.callRpc("listNotes", { vaultId: "personal" }),
    ).resolves.toMatchObject({
      entryOrder: ["second.md", "first.md"],
    });
  });

  it("keeps nested mutations confined to the selected vault root", async () => {
    const { harness } = await loadNotebook({ "draft.md": "# Draft" });
    const rootPath = lastNotebookDir!;

    await expect(
      harness.callRpc("createFolder", {
        vaultId: "personal",
        path: "projects",
      }),
    ).resolves.toEqual({ path: "projects" });
    await expect(
      harness.callRpc("movePath", {
        vaultId: "personal",
        from: "draft.md",
        to: "projects/plan.md",
      }),
    ).resolves.toEqual({ path: "projects/plan.md" });

    expect(harness.sdk.callsTo("files.mkdir")).toEqual([
      [
        {
          path: path.join(rootPath, "projects"),
          rootPath,
          recursive: false,
        },
      ],
    ]);
    expect(harness.sdk.callsTo("files.move")).toEqual([
      [
        {
          sourcePath: path.join(rootPath, "draft.md"),
          destinationPath: path.join(rootPath, "projects", "plan.md"),
          rootPath,
        },
      ],
    ]);
  });

  it("opens and saves absolute host Markdown files for the file opener", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });
    const rootPath = lastNotebookDir!;
    const filePath = path.join(rootPath, "plan.md");

    const source = {
      kind: "host",
      threadId: "thread_1",
      environmentId: null,
      projectId: "project_1",
    };

    await expect(
      harness.callRpc("openFile", { source, path: filePath }),
    ).resolves.toMatchObject({
      file: { content: "# Plan", sha256: "test-sha" },
      previewPath: "plan.md",
    });
    await expect(
      harness.callRpc("saveOpenedFile", {
        source,
        path: filePath,
        content: "# Updated",
        expectedSha256: "test-sha",
      }),
    ).resolves.toMatchObject({ outcome: "written", sha256: "written-sha" });
    expect(harness.sdk.callsTo("files.write").at(-1)).toEqual([
      {
        path: filePath,
        rootPath,
        content: "# Updated",
        expectedSha256: "test-sha",
      },
    ]);
  });

  it("routes explicit host opener reads, previews, and saves to that host", async () => {
    const rootPath = "/shared";
    const filePath = "/shared/plan.md";

    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: {
          mkdir: async () => ({ ok: true as const }),
          read: async ({ hostId, path: openedPath }) => ({
            path: openedPath,
            content:
              hostId === "host_remote" ? "# Remote plan" : "# Primary plan",
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: 13,
            modifiedAtMs: 1,
            sha256: hostId === "host_remote" ? "remote-sha" : "primary-sha",
          }),
          write: async ({ hostId }) => ({
            outcome: "written" as const,
            sha256:
              hostId === "host_remote"
                ? "remote-written-sha"
                : "primary-written-sha",
            sizeBytes: 21,
          }),
          createPreview: async ({ hostId }) => ({
            baseUrl:
              hostId === "host_remote" ? "/remote-preview" : "/primary-preview",
            expiresAtMs: Date.now() + 60_000,
          }),
        },
      },
    });

    await simpleNotes(host.api);
    host.harness.sdk.calls.length = 0;

    const source = {
      kind: "host",
      threadId: "thread_1",
      environmentId: null,
      projectId: "project_1",
      experimental_hostId: "host_remote",
    };

    await expect(
      host.harness.callRpc("openFile", { source, path: filePath }),
    ).resolves.toEqual({
      file: {
        path: filePath,
        content: "# Remote plan",
        contentEncoding: "utf8",
        mimeType: "text/markdown",
        sizeBytes: 13,
        modifiedAtMs: 1,
        sha256: "remote-sha",
      },
      preview: expect.objectContaining({ baseUrl: "/remote-preview" }),
      previewPath: "plan.md",
    });
    await expect(
      host.harness.callRpc("saveOpenedFile", {
        source,
        path: filePath,
        content: "# Updated remote plan",
        expectedSha256: "remote-sha",
      }),
    ).resolves.toEqual({
      outcome: "written",
      sha256: "remote-written-sha",
      sizeBytes: 21,
    });

    expect(host.harness.sdk.callsTo("files.read")).toEqual([
      [{ hostId: "host_remote", path: filePath, rootPath }],
    ]);
    expect(host.harness.sdk.callsTo("files.createPreview")).toEqual([
      [{ hostId: "host_remote", rootPath }],
    ]);
    expect(host.harness.sdk.callsTo("files.write")).toEqual([
      [
        {
          hostId: "host_remote",
          path: filePath,
          rootPath,
          content: "# Updated remote plan",
          expectedSha256: "remote-sha",
        },
      ],
    ]);
  });

  it("routes project-backed workspace files through the selected or primary source", async () => {
    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: {
          mkdir: async () => ({ ok: true as const }),
          read: async ({ path: openedPath }) => ({
            path: openedPath,
            content: "# Project plan",
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: 14,
            modifiedAtMs: 1,
            sha256: "project-sha",
          }),
          write: async () => ({
            outcome: "written" as const,
            sha256: "project-written-sha",
            sizeBytes: 22,
          }),
          createPreview: async () => ({
            baseUrl: "/project-preview",
            expiresAtMs: Date.now() + 60_000,
          }),
        },
        projects: {
          get: async () => ({
            sources: [
              {
                hostId: "host_remote",
                path: "/remote/project",
                isDefault: true,
                type: "local_path",
              },
              {
                hostId: "host_primary",
                path: "/primary/project",
                isDefault: false,
                type: "local_path",
              },
            ],
          }),
        },
        system: {
          config: async () => ({ primaryHostId: "host_primary" }),
        },
      },
    });

    await simpleNotes(host.api);
    host.harness.sdk.calls.length = 0;

    const selectedSource = {
      kind: "workspace",
      threadId: null,
      environmentId: null,
      projectId: "project_1",
      experimental_hostId: "host_remote",
    };

    await expect(
      host.harness.callRpc("openFile", {
        source: selectedSource,
        path: "docs/plan.md",
      }),
    ).resolves.toMatchObject({ previewPath: "docs/plan.md" });
    await expect(
      host.harness.callRpc("saveOpenedFile", {
        source: selectedSource,
        path: "docs/plan.md",
        content: "# Updated project plan",
        expectedSha256: "project-sha",
      }),
    ).resolves.toMatchObject({ outcome: "written" });
    await expect(
      host.harness.callRpc("openFile", {
        source: {
          kind: "workspace",
          threadId: null,
          environmentId: null,
          projectId: "project_1",
        },
        path: "docs/plan.md",
      }),
    ).resolves.toMatchObject({
      previewPath: "docs/plan.md",
    });
    await expect(
      host.harness.callRpc("openFile", {
        source: { ...selectedSource, experimental_hostId: "host_missing" },
        path: "docs/plan.md",
      }),
    ).rejects.toThrow("This project has no workspace on the selected host");

    expect(host.harness.sdk.callsTo("projects.get")).toEqual([
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
      [{ projectId: "project_1" }],
    ]);
    expect(host.harness.sdk.callsTo("system.config")).toEqual([[]]);
    expect(host.harness.sdk.callsTo("files.read")).toEqual([
      [
        {
          hostId: "host_remote",
          path: "/remote/project/docs/plan.md",
          rootPath: "/remote/project",
        },
      ],
      [
        {
          hostId: "host_primary",
          path: "/primary/project/docs/plan.md",
          rootPath: "/primary/project",
        },
      ],
    ]);
    expect(host.harness.sdk.callsTo("files.createPreview")).toEqual([
      [{ hostId: "host_remote", rootPath: "/remote/project" }],
      [{ hostId: "host_primary", rootPath: "/primary/project" }],
    ]);
    expect(host.harness.sdk.callsTo("files.write")).toEqual([
      [
        {
          hostId: "host_remote",
          path: "/remote/project/docs/plan.md",
          rootPath: "/remote/project",
          content: "# Updated project plan",
          expectedSha256: "project-sha",
        },
      ],
    ]);
  });

  it("opens and saves thread-storage Markdown files on the thread's host", async () => {
    const storageRootPath = String.raw`C:\omnyo\thread-storage\thread_1`;
    const openedPath = String.raw`C:\omnyo\thread-storage\thread_1\reports\plan.md`;

    const host = createFakePluginHost({
      pluginId: "simple-notes",
      sdk: {
        files: {
          mkdir: async () => ({ ok: true as const }),
          read: async ({ path: filePath }) => ({
            path: filePath,
            content: "# Thread plan",
            contentEncoding: "utf8" as const,
            mimeType: "text/markdown",
            sizeBytes: 13,
            modifiedAtMs: 1,
            sha256: "thread-sha",
          }),
          write: async () => ({
            outcome: "written" as const,
            sha256: "updated-thread-sha",
            sizeBytes: 17,
          }),
          createPreview: async () => ({
            baseUrl: "/api/v1/file-previews/thread-storage",
            expiresAtMs: Date.now() + 60_000,
          }),
        },
        threads: {
          storageLocation: async () => ({
            hostId: "host_remote",
            storageRootPath,
          }),
        },
      },
    });

    await simpleNotes(host.api);
    host.harness.sdk.calls.length = 0;

    const source = {
      kind: "thread-storage",
      threadId: "thread_1",
      environmentId: "stale_environment",
      projectId: "project_1",
    };

    await expect(
      host.harness.callRpc("openFile", {
        source,
        path: "reports/plan.md",
      }),
    ).resolves.toMatchObject({
      file: { content: "# Thread plan", sha256: "thread-sha" },
      previewPath: "reports/plan.md",
    });
    await expect(
      host.harness.callRpc("saveOpenedFile", {
        source,
        path: "reports/plan.md",
        content: "# Updated thread",
        expectedSha256: "thread-sha",
      }),
    ).resolves.toMatchObject({
      outcome: "written",
      sha256: "updated-thread-sha",
    });

    expect(host.harness.sdk.callsTo("threads.storageLocation")).toEqual([
      [{ threadId: "thread_1" }],
      [{ threadId: "thread_1" }],
    ]);
    expect(host.harness.sdk.callsTo("files.read")).toEqual([
      [
        {
          hostId: "host_remote",
          path: openedPath,
          rootPath: storageRootPath,
        },
      ],
    ]);
    expect(host.harness.sdk.callsTo("files.createPreview")).toEqual([
      [{ hostId: "host_remote", rootPath: storageRootPath }],
    ]);
    expect(host.harness.sdk.callsTo("files.write")).toEqual([
      [
        {
          hostId: "host_remote",
          path: openedPath,
          rootPath: storageRootPath,
          content: "# Updated thread",
          expectedSha256: "thread-sha",
        },
      ],
    ]);
  });

  it("rejects thread-storage paths that escape the confined root", async () => {
    const { harness } = await loadNotebook({ "plan.md": "# Plan" });

    await expect(
      harness.callRpc("openFile", {
        source: {
          kind: "thread-storage",
          threadId: "thread_1",
          environmentId: "environment_1",
          projectId: "project_1",
        },
        path: "../outside.md",
      }),
    ).rejects.toThrow("Invalid thread-storage path");
    expect(harness.sdk.callsTo("threads.storageLocation")).toEqual([]);
  });

  it("publishes watched filesystem changes without waiting for the poll", async () => {
    const changeListeners: Array<() => void> = [];
    const closeWatcher = vi.fn();
    const watchedRoots: string[] = [];

    const { harness } = await loadNotebook(
      { "plan.md": "# Plan" },
      (rootPath, onChange) => {
        watchedRoots.push(rootPath);
        changeListeners.push(onChange);

        return {
          close: closeWatcher,
          on: () => undefined,
        };
      },
    );

    const service = harness.runService("watch-vaults");

    try {
      expect(watchedRoots).toEqual([lastNotebookDir]);
      const notifyChange = changeListeners[0];

      if (!notifyChange) {
        throw new Error("Expected vault watcher callback");
      }

      const provider = harness.registrations.mentionProviders[0]!;

      const context = {
        trigger: "@" as const,
        query: "",
        projectId: null,
        threadId: null,
      };

      expect(await provider.search(context)).toMatchObject([{ title: "Plan" }]);
      await writeFile(path.join(lastNotebookDir!, "plan.md"), "# Updated");
      notifyChange();
      expect(await provider.search(context)).toMatchObject([
        { title: "Updated" },
      ]);
      await waitForSignal(
        () =>
          harness.realtimeSignals.some(
            (signal) =>
              signal.channel === "vault-changed" &&
              isRecord(signal.payload) &&
              signal.payload.vaultId === "personal",
          ),
        1_000,
      );
    } finally {
      service.controller.abort();
      await service.done;
    }

    expect(closeWatcher).toHaveBeenCalledOnce();
  });
});

describe("Docs proposals", () => {
  async function setupProposal() {
    const host = await loadVirtualSyncVault({
      "/vault/letter.md": {
        content: "A simple place.",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const file = host.files.get("/vault/letter.md")!;

    const proposal = await host.harness.behavior.callRpc("proposeNote", {
      path: "letter.md",
      content: "A calmer space.",
      expectedSha256: virtualSha(file),
      expectedVersion: null,
    });

    return { ...host, proposal };
  }

  it("moves proposals with files and folders and clears removed paths", async () => {
    const { harness, setUtf8 } = await setupProposal();
    await harness.behavior.callRpc("movePath", {
      from: "letter.md",
      to: "drafts/letter.md",
    });
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toBeNull();
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "drafts/letter.md",
      }),
    ).toMatchObject({ path: "drafts/letter.md", content: "A calmer space." });
    await harness.behavior.callRpc("movePath", {
      from: "drafts",
      to: "renamed",
    });
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "renamed/letter.md",
      }),
    ).toMatchObject({ path: "renamed/letter.md" });
    await harness.behavior.callRpc("resolveProposal", {
      path: "renamed/letter.md",
      action: "accept",
      expectedVersion: 1,
    });
    await harness.behavior.callRpc("deletePath", {
      path: "renamed",
      recursive: true,
    });
    setUtf8("/vault/renamed/letter.md", "Unrelated document");
    expect(
      await harness.behavior.callRpc("readProposal", {
        path: "renamed/letter.md",
      }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("cleans file proposals after queued edits and preserves them on failed moves", async () => {
    const { harness, setUtf8 } = await setupProposal();
    setUtf8("/vault/existing.md", "Another document");
    await expect(
      harness.behavior.callRpc("movePath", {
        from: "letter.md",
        to: "existing.md",
      }),
    ).rejects.toThrow("EEXIST");
    await Promise.all([
      harness.behavior.callRpc("updateProposal", {
        path: "letter.md",
        expectedVersion: 1,
        content: "Updated",
      }),
      harness.behavior.callRpc("deletePath", { path: "letter.md" }),
    ]);
    setUtf8("/vault/letter.md", "Replacement");
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("does not expose proposals when a removed vault ID is reused", async () => {
    const { harness } = await setupProposal();
    await harness.behavior.callRpc("createVault", {
      name: "Other",
      rootPath: "/other",
    });
    await harness.behavior.callRpc("removeVault", { vaultId: "personal" });
    await harness.behavior.callRpc("createVault", {
      name: "Personal",
      rootPath: "/replacement",
    });
    expect(
      await harness.behavior.callRpc("readProposal", {
        vaultId: "personal",
        path: "letter.md",
      }),
    ).toBeNull();
    await harness.lifecycle.dispose();
  });

  it("keeps candidates separate and restores diff after accept, undo, redo", async () => {
    const { harness, files } = await setupProposal();
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "accept",
    });
    expect(files.get("/vault/letter.md")?.content).toBe("A calmer space.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 2,
      action: "undo",
    });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    expect(
      await harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 3,
        action: "redo",
      }),
    ).toMatchObject({ status: "pending", version: 4 });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    const reloaded = await harness.lifecycle.reload(simpleNotes);
    expect(
      await reloaded.harness.behavior.callRpc("readProposal", {
        path: "letter.md",
      }),
    ).toMatchObject({ status: "pending", version: 4 });
    await reloaded.harness.lifecycle.dispose();
  });

  it("rejects late replacements and restores rejected proposals with undo", async () => {
    const { harness, files } = await setupProposal();
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "reject",
    });
    await expect(
      harness.behavior.callRpc("proposeNote", {
        path: "letter.md",
        expectedVersion: 1,
        expectedSha256: virtualSha(files.get("/vault/letter.md")!),
        content: "Late response",
      }),
    ).rejects.toThrow("proposal changed");
    expect(
      await harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 2,
        action: "undo",
      }),
    ).toMatchObject({ status: "pending", version: 3 });
    expect(files.get("/vault/letter.md")?.content).toBe("A simple place.");
    await harness.lifecycle.dispose();
  });

  it("preserves external edits on acceptance and undo conflicts", async () => {
    const { harness, setUtf8, files } = await setupProposal();
    setUtf8("/vault/letter.md", "User's edit");
    await expect(
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 1,
        action: "accept",
      }),
    ).rejects.toThrow("document changed");
    setUtf8("/vault/letter.md", "A simple place.");
    await harness.behavior.callRpc("resolveProposal", {
      path: "letter.md",
      expectedVersion: 1,
      action: "accept",
    });
    setUtf8("/vault/letter.md", "Newer edit");
    await expect(
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 2,
        action: "undo",
      }),
    ).rejects.toThrow("overwrite newer edits");
    expect(files.get("/vault/letter.md")?.content).toBe("Newer edit");
    await harness.lifecycle.dispose();
  });

  it("reads CLI candidates from workspace files without writing the document", async () => {
    const { harness, files } = await loadVirtualSyncVault({
      "/vault/letter.md": {
        content: "Original",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
      "/work/candidate.md": {
        content: "Proposed",
        contentEncoding: "utf8",
        modifiedAtMs: 1,
      },
    });

    const result = await harness.behavior.runCli([
      "propose",
      "letter.md",
      "--file",
      "/work/candidate.md",
      "--expected-sha256",
      virtualSha(files.get("/vault/letter.md")!),
      "--version",
      "none",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout ?? "")).toMatchObject({
      content: "Proposed",
      status: "pending",
      version: 1,
    });
    expect(files.get("/vault/letter.md")?.content).toBe("Original");
    await harness.lifecycle.dispose();
  });

  it("serializes concurrent resolutions and candidate edits", async () => {
    const { harness } = await setupProposal();

    const results = await Promise.allSettled([
      harness.behavior.callRpc("updateProposal", {
        path: "letter.md",
        expectedVersion: 1,
        content: "Edited candidate",
      }),
      harness.behavior.callRpc("resolveProposal", {
        path: "letter.md",
        expectedVersion: 1,
        action: "accept",
      }),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(
      await harness.behavior.callRpc("readProposal", { path: "letter.md" }),
    ).toMatchObject({
      content: "Edited candidate",
      status: "pending",
      version: 2,
    });
    await harness.lifecycle.dispose();
  });

  it.each([
    [["--help"], 0],
    [["proposal"], 2],
    [["propose"], 2],
    [["read"], 2],
    [["unknown-subcommand"], 2],
  ])(
    "handles docs CLI help and usage validation for %j",
    async (argv, code) => {
      const { harness } = await loadNotebook({
        "letter.md": "Initial body",
      });

      const result = await harness.behavior.runCli(argv);

      expect(result.exitCode).toBe(code);

      if (code === 0) {
        expect(result.stdout).toContain("proposal");
        expect(result.stdout).toContain("propose");
      } else {
        expect(result.stderr.trim().length).toBeGreaterThan(0);
      }
    },
  );

  it("answers docs CLI --json vaults, list, read, proposal, and missing path queries", async () => {
    const { harness } = await loadNotebook({
      "letter.md": "Initial body",
    });

    const vaultsJson = await harness.behavior.runCli(["vaults", "--json"]);
    const listJson = await harness.behavior.runCli(["list", "--json"]);

    const readJson = await harness.behavior.runCli([
      "read",
      "letter.md",
      "--json",
    ]);

    const proposal = await harness.behavior.runCli([
      "proposal",
      "letter.md",
      "--json",
    ]);

    const missingRead = await harness.behavior.runCli([
      "read",
      "missing.md",
      "--json",
    ]);

    expect(vaultsJson.exitCode).toBe(0);
    expect(JSON.parse(vaultsJson.stdout)).toEqual([
      expect.objectContaining({ id: "personal" }),
    ]);
    expect(listJson.exitCode).toBe(0);
    expect(JSON.parse(listJson.stdout)).toMatchObject({
      entries: expect.arrayContaining([
        expect.objectContaining({ path: "letter.md" }),
      ]),
    });
    expect(readJson.exitCode).toBe(0);
    expect(JSON.parse(readJson.stdout)).toMatchObject({
      path: "letter.md",
      content: "Initial body",
    });
    expect(proposal.exitCode).toBe(0);
    expect(JSON.parse(proposal.stdout)).toBeNull();
    expect(missingRead.exitCode).toBe(1);
    expect(missingRead.stderr.length).toBeGreaterThan(0);
  });
});
