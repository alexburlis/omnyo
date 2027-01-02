import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import type { HistoryEntry } from "./history-prompt.js";
import { createStarredPromptStore } from "./store.js";
import plugin from "./server.js";
import {
  promptLibraryRpcContract,
  savedPromptTransferSchema,
  starredPromptTransferSchema,
} from "./contract.js";

function text(value: string): HistoryEntry["input"] {
  return [{ type: "text", text: value, mentions: [] }];
}

function draft(value: string) {
  return { text: value, mentions: [] };
}

function entry(
  id: string,
  createdAt: number,
  value: string,
  location: {
    projectId?: string;
    threadId?: string;
    scope?: HistoryEntry["scope"];
  } = {},
): HistoryEntry {
  return {
    id,
    createdAt,
    input: text(value),
    projectId: location.projectId ?? "proj_a",
    threadId: location.threadId ?? "thr_a",
    scope: location.scope ?? "thread",
  };
}

function historyList(history: HistoryEntry[]) {
  return vi.fn(async (args: { cursor?: string; limit?: string } = {}) => {
    const newestFirst = [...history].sort(
      (left, right) =>
        right.createdAt - left.createdAt || right.id.localeCompare(left.id),
    );

    const start = args.cursor === undefined ? 0 : Number(args.cursor);
    const limit = Number(args.limit ?? "100");
    const end = start + limit;

    return {
      entries: newestFirst.slice(start, end),
      nextCursor: end < newestFirst.length ? String(end) : null,
    };
  });
}

async function setup(entries: readonly HistoryEntry[]) {
  const history = [...entries];
  const list = historyList(history);

  const fake = createFakePluginHost({
    pluginId: "prompt-library",
    sdk: {
      plugins: { list: async () => ({ plugins: [] }) },
      experimental_promptHistory: { list },
      projects: {
        list: async () => [
          { id: "proj_a", name: "Alpha" },
          { id: "proj_b", name: "Beta" },
        ],
      },
    },
  });

  hosts.push(fake.harness);

  await plugin(fake.api);

  const call = (method: string, input: unknown) =>
    fake.harness.behavior.callRpc(method, input);

  return { ...fake, history, list, call };
}

const GLOBAL = {
  scope: "global",
  projectId: null,
  threadId: null,
  composer: "follow-up",
} as const;

type Host = ReturnType<typeof createFakePluginHost>;

const hosts: Host["harness"][] = [];

async function globalSearch(
  call: Awaited<ReturnType<typeof setup>>["call"],
  query: string,
) {
  return promptLibraryRpcContract.search.output.parse(
    await call("search", { ...GLOBAL, query }),
  );
}

afterEach(async () => {
  vi.useRealTimers();

  for (const host of hosts.splice(0)) await host.dispose();
});

describe("prompt library server", () => {
  it("merges optional saved prompts from running skill-discovery and lists starred prompts", async () => {
    let skillsRunning = true;

    let malformed = false;

    const fake = createFakePluginHost({
      sdk: {
        experimental_promptHistory: {
          list: async () => ({ entries: [], nextCursor: null }),
        },
        plugins: {
          list: async () => ({
            plugins: skillsRunning
              ? [
                  {
                    id: "skill-discovery",
                    source: "builtin:skill-discovery",
                    repositoryUrl: null,
                    enabled: true,
                    status: "running",
                    version: "0.7.0",
                  },
                ]
              : [],
          }),
          callRpc: async ({ method }) => {
            expect(method).toBe("listSavedPrompts");

            if (malformed) return [{ id: "missing-body" }];

            return [
              {
                id: "saved_1",
                title: "Release check",
                body: "Review release notes",
                projectId: "proj_a",
                environmentId: null,
              },
              {
                id: "saved_2",
                title: "Other project",
                body: "Deploy staging",
                projectId: "proj_b",
                environmentId: null,
              },
              {
                id: "saved_3",
                title: "Foreign",
                body: "Foreign plans",
                projectId: "proj_a",
                environmentId: null,
              },
            ];
          },
        },
      },
    });

    hosts.push(fake.harness);

    plugin(fake.api);

    const starred = await fake.harness.behavior.callRpcParsed(
      "star",
      { prompt: draft("Review release notes") },
      { schema: promptLibraryRpcContract.star.output },
    );

    expect(
      await fake.harness.behavior.callRpcParsed("listStarred", null, {
        schema: promptLibraryRpcContract.listStarred.output,
      }),
    ).toEqual([
      expect.objectContaining({
        id: starred.id,
        prompt: draft("Review release notes"),
      }),
    ]);

    const scoped = await fake.harness.behavior.callRpcParsed(
      "search",
      {
        query: "",
        scope: "project",
        projectId: "proj_b",
        threadId: null,
        composer: "follow-up",
      },
      { schema: promptLibraryRpcContract.search.output },
    );

    expect(scoped.prompts).toEqual([
      expect.objectContaining({
        kind: "starred",
        id: starred.id,
      }),
      expect.objectContaining({
        kind: "saved",
        id: "saved_2",
        title: "Other project",
        starredId: null,
      }),
    ]);

    const globalResult = await fake.harness.behavior.callRpcParsed(
      "search",
      { ...GLOBAL, query: "release" },
      { schema: promptLibraryRpcContract.search.output },
    );

    expect(globalResult.prompts.map((row) => row.kind)).toEqual(["starred"]);

    malformed = true;
    expect(
      await fake.harness.behavior.callRpc("search", { ...GLOBAL, query: "" }),
    ).toMatchObject({
      prompts: [{ id: starred.id }],
      savedPromptsUnavailable: true,
    });
    skillsRunning = false;

    const standalone = await fake.harness.behavior.callRpcParsed(
      "search",
      { ...GLOBAL, query: "" },
      { schema: promptLibraryRpcContract.search.output },
    );

    expect(standalone.prompts.map((row) => row.id)).toEqual([starred.id]);
  });

  it("imports staged skill-discovery stars once, deduplicates by text, and never resurrects unstarred prompts", async () => {
    const fake = createFakePluginHost({
      sdk: {
        experimental_promptHistory: {
          list: async () => ({ entries: [], nextCursor: null }),
        },
        plugins: { list: async () => ({ plugins: [] }) },
      },
    });

    hosts.push(fake.harness);

    const db = fake.api.storage.database();

    db.exec(`CREATE TABLE prompt_library_legacy_prompts (
      source_id TEXT NOT NULL,
      prompt_id TEXT NOT NULL,
      prompt_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      PRIMARY KEY (source_id, prompt_id)
    )`);
    db.prepare(
      "INSERT INTO prompt_library_legacy_prompts VALUES (?, ?, ?, ?, ?)",
    ).run(
      "skill-discovery",
      "skill_star_1",
      JSON.stringify(draft("Migrated star")),
      10,
      20,
    );

    plugin(fake.api);

    expect(
      await fake.harness.behavior.callRpcParsed("listStarred", null, {
        schema: promptLibraryRpcContract.listStarred.output,
      }),
    ).toEqual([
      {
        id: "skill_star_1",
        prompt: draft("Migrated star"),
        createdAt: 10,
        lastUsedAt: 20,
      },
    ]);

    expect(
      await fake.harness.behavior.callRpc("unstar", { id: "skill_star_1" }),
    ).toEqual({ unstarred: true });

    const restartedStore = createStarredPromptStore(db);

    expect(restartedStore.list()).toEqual([]);
  });

  it("keeps listed IDs authoritative across staged text and ID collisions and skips damaged rows", async () => {
    const { api } = await setup([]);
    const db = api.storage.database();
    const native = createStarredPromptStore(db).star(draft("Native"), 1);

    if (!native) throw new Error("Missing native prompt");
    db.exec(`CREATE TABLE prompt_library_legacy_prompts (
      source_id TEXT NOT NULL,
      prompt_id TEXT NOT NULL,
      prompt_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      PRIMARY KEY (source_id, prompt_id)
    )`);

    const stage = db.prepare(
      "INSERT INTO prompt_library_legacy_prompts VALUES (?, ?, ?, ?, ?)",
    );

    stage.run("skill-discovery", "broken", "{", 2, null);
    stage.run(
      "skill-discovery",
      "alias",
      JSON.stringify(draft("Native")),
      3,
      null,
    );
    stage.run(
      "skill-discovery",
      native.id,
      JSON.stringify(draft("Imported")),
      4,
      null,
    );
    const store = createStarredPromptStore(db, api.log);
    expect(store.list()).toHaveLength(2);
    const imported = store.list().find((row) => row.prompt.text === "Imported");

    if (!imported) throw new Error("Missing imported prompt");
    expect(imported.id).not.toBe(native.id);
    store.markUsed(native.id, 5);
    expect(store.list()[0]).toMatchObject({ id: native.id, lastUsedAt: 5 });
    store.markUsed("alias", 6);
    expect(store.list()[0]).toMatchObject({ id: native.id, lastUsedAt: 6 });
    expect(store.unstar(native.id)).toBe(true);
    expect(store.unstar(native.id)).toBe(false);
    expect(store.list()).toEqual([imported]);
    expect(store.unstar(imported.id)).toBe(true);
    expect(createStarredPromptStore(db, api.log).list()).toEqual([]);
  });

  it("limits project searches to matching history", async () => {
    const { call } = await setup([
      entry("here", 1, "alpha"),
      entry("there", 2, "beta", { projectId: "proj_b" }),
    ]);

    expect(
      await call("search", {
        ...GLOBAL,
        query: "",
        scope: "project",
        projectId: "proj_a",
      }),
    ).toMatchObject({ prompts: [{ id: "here" }] });
  });

  it("rejects overlapping mention ranges before storing a star", async () => {
    const { call } = await setup([]);
    const mention = { kind: "project", projectId: "p1", label: "x" };
    await expect(
      call("star", {
        prompt: {
          text: "test",
          mentions: [
            { ...mention, from: 1, to: 3 },
            { ...mention, from: 0, to: 2 },
          ],
        },
      }),
    ).rejects.toThrow();
    expect(await call("listStarred", null)).toEqual([]);
  });
  it("searches a full pasted prompt including text beyond 256 characters", async () => {
    const prefix =
      "Please verify the changes on this branch and explain the results. ".repeat(
        8,
      );

    const query = `${prefix}zebra`;

    const { call } = await setup([
      entry("match", 1, query),
      entry("other", 2, `${prefix}yak`),
    ]);

    await expect(call("search", { ...GLOBAL, query })).resolves.toMatchObject({
      prompts: [{ id: "match" }],
    });
  });

  it("lists starred prompts first and collapses repeated history, newest first", async () => {
    const { call } = await setup([
      entry("h1", 1, "write the release notes"),
      entry("h2", 2, "fix the timeline cache", { projectId: "proj_b" }),
      entry("h3", 3, "write the release notes"),
    ]);

    const starred = await call("star", {
      prompt: draft("fix the timeline cache"),
    });

    const result = await call("search", { ...GLOBAL, query: "" });

    expect(result).toMatchObject({
      prompts: [
        { kind: "starred", id: (starred as { id: string }).id },
        { kind: "recent", id: "h3", projectName: "Alpha", starredId: null },
        {
          kind: "recent",
          id: "h2",
          projectName: "Beta",
          starredId: (starred as { id: string }).id,
        },
      ],
    });
  });

  it("turns history mentions and attachments into a composer prompt", async () => {
    const { call } = await setup([
      {
        id: "h1",
        createdAt: 1,
        projectId: "proj_a",
        threadId: "thr_a",
        scope: "thread",
        input: [
          {
            type: "text",
            text: "see @a.ts",
            mentions: [
              {
                start: 4,
                end: 9,
                resource: {
                  kind: "path",
                  source: "workspace",
                  entryKind: "file",
                  path: "src/a.ts",
                  label: "a.ts",
                },
              },
            ],
          },
          {
            type: "text",
            text: "then #42",
            mentions: [
              {
                start: 5,
                end: 8,
                resource: {
                  kind: "plugin",
                  pluginId: "github",
                  itemId: "issues:42",
                  label: "#42",
                },
              },
            ],
          },
          { type: "localImage", path: ".omnyo/attachments/shot.png" },
        ],
      },
    ]);

    const result = (await call("search", {
      ...GLOBAL,
      projectId: "proj_a",
      query: "",
    })) as {
      prompts: { prompt: unknown }[];
    };

    expect(result.prompts[0]?.prompt).toEqual({
      text: "see @a.ts\n\nthen #42",
      mentions: [
        {
          from: 4,
          to: 9,
          kind: "path",
          source: "workspace",
          entryKind: "file",
          path: "src/a.ts",
          label: "a.ts",
        },
        {
          from: 16,
          to: 19,
          kind: "plugin",
          pluginId: "github",
          provider: "issues",
          id: "42",
          label: "#42",
        },
      ],
      attachments: [
        {
          type: "localImage",
          path: ".omnyo/attachments/shot.png",
          name: "shot.png",
          sizeBytes: 0,
        },
      ],
    });
  });

  it.each([
    { type: "localFile", ownership: { sourceProjectId: "proj_b" } },
    { type: "localImage", ownership: { sourceProjectId: "proj_b" } },
    { type: "localFile", ownership: { hostId: "machine_b" } },
    { type: "localImage", ownership: { hostId: "machine_b" } },
  ] as const)(
    "preserves extra fields on cross-project history attachments through RPC ($type, $ownership)",
    async ({ type, ownership }) => {
      const foreign = entry("foreign", 1, "@project:proj_b review", {
        projectId: "proj_b",
      });

      const attachment = {
        type,
        path: ".omnyo/attachments/private.txt",
        name: "private.txt",
        sizeBytes: 42,
        ...ownership,
        futureOwnership: { project: "proj_b", token: "portable" },
      };

      foreign.input = [
        {
          type: "text",
          text: "@project:proj_b review",
          mentions: [
            {
              start: 0,
              end: 15,
              resource: { kind: "project", projectId: "proj_b", label: "Beta" },
            },
          ],
        },
        attachment,
      ];
      const { call } = await setup([foreign]);

      const result = await call("search", {
        ...GLOBAL,
        projectId: "proj_a",
        query: "",
      });

      expect(result).toMatchObject({
        prompts: [
          {
            projectId: "proj_b",
            prompt: {
              text: "@project:proj_b review",
              mentions: [
                {
                  from: 0,
                  to: 15,
                  kind: "project",
                  projectId: "proj_b",
                  label: "Beta",
                },
              ],
              attachments: [attachment],
            },
          },
        ],
      });
    },
  );

  it("rejects malformed mentions before saving a starred prompt", async () => {
    const { call } = await setup([]);

    for (const mention of [
      { from: 0, to: 4, kind: "project", label: "Project" },
      {
        from: 0,
        to: 99,
        kind: "project",
        projectId: "proj_a",
        label: "Project",
      },
    ]) {
      await expect(
        call("star", { prompt: { text: "test", mentions: [mention] } }),
      ).rejects.toThrow();
    }

    await expect(call("search", { ...GLOBAL, query: "" })).resolves.toEqual({
      prompts: [],
    });
  });

  it("matches every word inside one prompt word and highlights it", async () => {
    const { call } = await setup([
      entry("h1", 1, "fix the timeline cache"),
      entry("h2", 2, "timeline only"),
      entry("h3", 3, "unrelated prompt"),
      entry("h4", 4, "the main line can catch errors"),
    ]);

    const result = await globalSearch(call, "tmln cach");

    expect(result.prompts.map((row) => row.id)).toEqual(["h1"]);
    expect(result.prompts[0]?.snippet.highlights).toEqual([
      [8, 9],
      [10, 11],
      [12, 13],
      [14, 15],
      [17, 21],
    ]);
  });

  it("ignores case and never matches letters scattered across words", async () => {
    const { call } = await setup([
      entry("h1", 1, "Secret questions are rejected because the current shell"),
      entry("h2", 2, "please squash these commits"),
      entry("h3", 3, "Squashed before merging"),
    ]);

    const result = await globalSearch(call, "Squash");

    expect(result.prompts.map((row) => row.id)).toEqual(["h3", "h2"]);
  });

  it("ranks a search as one list by prefix, then match quality, then relevance", async () => {
    const { call } = await setup([
      entry("h1", 1, "deploy the preview"),
      entry("h2", 2, "delete old preview logs yearly"),
      entry("h3", 3, "Deploy later"),
      entry("h4", 4, "please deploy the docs"),
      entry("h5", 5, "now deploy staging"),
      entry("h6", 6, "redeploy the api"),
    ]);

    await call("star", { prompt: draft("please deploy the docs") });
    await call("star", { prompt: draft("deploy staging") });

    const result = await globalSearch(call, "deploy");

    expect(result.prompts.map((row) => [row.kind, row.prompt.text])).toEqual([
      ["starred", "deploy staging"],
      ["recent", "Deploy later"],
      ["recent", "deploy the preview"],
      ["starred", "please deploy the docs"],
      ["recent", "now deploy staging"],
      ["recent", "redeploy the api"],
    ]);
  });

  it("searches all history, beyond the newest page", async () => {
    const { call, list } = await setup([
      entry("old", 1, "migrate the billing tables"),
      ...Array.from({ length: 1200 }, (_, index) =>
        entry(`new-${index}`, 10 + index, `recent prompt ${index}`),
      ),
    ]);

    const result = await globalSearch(call, "mgrt blng");

    expect(result.prompts.map((row) => row.id)).toEqual(["old"]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("lists the 30 newest prompts without a query", async () => {
    const { call } = await setup(
      Array.from({ length: 1200 }, (_, index) =>
        entry(`h${index}`, index, `prompt number ${index}`),
      ),
    );

    const result = await globalSearch(call, "");

    expect(result.prompts).toHaveLength(30);
    expect(result.prompts[0]?.id).toBe("h1199");
  });

  it("finds a word typed with one typo and highlights it", async () => {
    const { call } = await setup([
      entry("h1", 1, "please deploy the docs"),
      entry("h2", 2, "unrelated prompt"),
    ]);

    const result = await globalSearch(call, "dpeloy");

    expect(result.prompts.map((row) => row.id)).toEqual(["h1"]);
    expect(result.prompts[0]?.snippet.highlights).toEqual([[7, 13]]);
  });

  it("ranks an exact word above newer partial matches", async () => {
    const { call } = await setup([
      entry("h1", 1, "write a test first"),
      entry("h2", 2, "run the tests"),
      entry("h3", 3, "update the attestation"),
    ]);

    const result = await globalSearch(call, "test");

    expect(result.prompts.map((row) => row.id)).toEqual(["h1", "h2", "h3"]);
  });

  it("ranks prompts of the searching composer's kind first within a match type", async () => {
    const { call } = await setup([
      entry("start", 1, "investigate the flaky login test", {
        scope: "project",
      }),
      entry("follow", 2, "the login test is still flaky"),
    ]);

    const search = async (composer: "new-thread" | "follow-up") =>
      (
        (await call("search", { ...GLOBAL, composer, query: "flaky" })) as {
          prompts: { id: string }[];
        }
      ).prompts.map((row) => row.id);

    expect(await search("new-thread")).toEqual(["start", "follow"]);
    expect(await search("follow-up")).toEqual(["follow", "start"]);
  });

  it("weighs how often a word appears against how old the prompt is", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.UTC(2026, 9, 8);
    vi.setSystemTime(now);
    const day = 86_400_000;

    const { call } = await setup([
      entry("old", now - 30 * day, "we should ship ship ship it"),
      entry("new", now, "can you ship it"),
      entry("day", now - day, "time to ship the ship"),
    ]);

    const result = await globalSearch(call, "ship");

    expect(result.prompts.map((row) => row.id)).toEqual(["day", "new", "old"]);
  });

  it("adds new prompts on later searches and keeps prompts core no longer returns", async () => {
    const { call, history, list } = await setup([
      entry("h1", 1, "first prompt"),
    ]);

    await call("search", { ...GLOBAL, query: "" });
    history.push(entry("h2", 2, "second prompt"));
    history.splice(0, 1);
    list.mockClear();

    const result = await globalSearch(call, "");

    expect(result.prompts.map((row) => row.id)).toEqual(["h2", "h1"]);
    expect(list).toHaveBeenCalledOnce();
  });

  it("scopes history to the thread or project and skips a missing target", async () => {
    const { call, list } = await setup([
      entry("h1", 1, "in thread a", { threadId: "thr_a" }),
      entry("h2", 2, "in thread b", { threadId: "thr_b" }),
    ]);

    const thread = (await call("search", {
      query: "",
      scope: "thread",
      projectId: "proj_a",
      threadId: "thr_b",
      composer: "follow-up",
    })) as { prompts: { id: string }[] };

    expect(thread.prompts.map((row) => row.id)).toEqual(["h2"]);

    list.mockClear();

    const missing = (await call("search", {
      query: "",
      scope: "project",
      projectId: null,
      threadId: null,
      composer: "new-thread",
    })) as { prompts: unknown[] };

    expect(missing.prompts).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it("dedupes starred prompts by text and orders them by last use", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const { call } = await setup([]);

    const first = (await call("star", {
      prompt: draft("first prompt"),
    })) as { id: string };

    vi.setSystemTime(2_000);

    const second = (await call("star", { prompt: draft("second prompt") })) as {
      id: string;
    };

    const duplicate = (await call("star", {
      prompt: draft("first prompt"),
    })) as { id: string };

    expect(duplicate.id).toBe(first.id);

    vi.setSystemTime(3_000);
    await call("markUsed", { id: first.id });

    const listed = await globalSearch(call, "");

    expect(listed.prompts.map((row) => row.id)).toEqual([first.id, second.id]);
    expect(listed.prompts[0]?.prompt).toEqual(draft("first prompt"));

    await expect(call("unstar", { id: second.id })).resolves.toEqual({
      unstarred: true,
    });
    await expect(call("unstar", { id: second.id })).resolves.toEqual({
      unstarred: false,
    });
  });

  it("rejects saving a prompt with no text", async () => {
    const { call } = await setup([]);
    await expect(call("star", { prompt: draft("   ") })).rejects.toThrow(
      "A starred prompt needs some text.",
    );
  });

  it("manages starred prompts and searches from the CLI", async () => {
    const { harness } = await setup([entry("h1", 1, "deploy the preview")]);

    const starred = await harness.behavior.runCli([
      "star",
      "review",
      "this",
      "diff",
      "--json",
    ]);

    expect(starred.exitCode).toBe(0);
    const { id } = JSON.parse(starred.stdout ?? "") as { id: string };

    const list = await harness.behavior.runCli(["list"]);
    expect(list.stdout).toBe(`${id}  review this diff`);

    const search = await harness.behavior.runCli([
      "search",
      "deploy",
      "--json",
    ]);

    expect(JSON.parse(search.stdout ?? "")).toEqual({
      prompts: [expect.objectContaining({ kind: "recent", id: "h1" })],
    });

    await expect(
      harness.behavior.runCli(["unstar", id]),
    ).resolves.toMatchObject({
      exitCode: 0,
      stdout: `Unstarred ${id}`,
    });
    await expect(
      harness.behavior.runCli(["unstar", id]),
    ).resolves.toMatchObject({
      exitCode: 1,
    });
  });

  it("validates saved/starred transfer schemas and RPC negative inputs", async () => {
    const { call, harness } = await setup([entry("h1", 1, "ship release")]);

    expect(await call("listStarred", null)).toEqual([]);

    const savedTransfer = {
      id: "s1",
      title: "Release",
      body: "Run checks",
      projectId: "proj_a",
      environmentId: null,
    };

    expect(savedPromptTransferSchema.safeParse(savedTransfer).success).toBe(
      true,
    );
    expect(
      savedPromptTransferSchema.safeParse({ ...savedTransfer, extra: true })
        .success,
    ).toBe(false);
    expect(
      starredPromptTransferSchema.safeParse({
        id: "",
        prompt: draft("hi"),
        createdAt: 1,
        lastUsedAt: null,
      }).success,
    ).toBe(false);

    const starred = (await call("star", { prompt: draft("ship release") })) as {
      id: string;
    };

    const listStarred = (await call("listStarred", null)) as { id: string }[];

    expect(listStarred).toHaveLength(1);
    expect(listStarred[0]?.id).toBe(starred.id);
    expect(starredPromptTransferSchema.safeParse(listStarred[0]).success).toBe(
      true,
    );

    await expect(call("unstar", { id: "" })).rejects.toThrow();
    await expect(call("markUsed", { id: "" })).rejects.toThrow();

    await expect(
      harness.behavior.runCli(["star", "   "]),
    ).resolves.toMatchObject({ exitCode: 1 });
    await expect(
      harness.behavior.runCli(["unstar", "missing-id", "--json"]),
    ).resolves.toMatchObject({ exitCode: 1 });
    const listed = await harness.behavior.runCli(["list", "--json"]);
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual(listStarred);
  });

  it("returns optional listSavedPrompts safely when skill-discovery is unavailable", async () => {
    const unavailableHost = await setup([]);

    const searchResult = await unavailableHost.harness.behavior.callRpc(
      "search",
      { ...GLOBAL, query: "" },
    );

    expect(searchResult).toEqual({ prompts: [] });
    expect(
      promptLibraryRpcContract.listStarred.output.safeParse(
        await unavailableHost.harness.behavior.callRpc("listStarred", null),
      ).success,
    ).toBe(true);

    const directStore = createStarredPromptStore(
      unavailableHost.api.storage.database(),
    );

    expect(directStore.list()).toEqual([]);
    expect(directStore.unstar("nonexistent")).toBe(false);
  });
});
